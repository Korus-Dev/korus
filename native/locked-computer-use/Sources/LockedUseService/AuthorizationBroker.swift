import Foundation
import LockedUseCore
import LockedUseIPC
import os

final class AuthorizationBroker: @unchecked Sendable {
  private let mutex = NSLock()
  private var grants = UnlockGrants()
  private var pending: (nonce: String, turn: String)?
  private let listener: Int32
  private let endpointClaim: Int32
  private let path: String
  private let uid = getuid()
  private var stopped = false
  private let log = Logger(subsystem: "LockedComputerUse", category: "authorization")
  private let appleRequirement = "anchor apple and (identifier \"com.apple.authorizationhosthelper.arm64\" or identifier \"com.apple.authorizationhosthelper.x86_64\")"

  init(config: Configuration) throws {
    path = config.socket
    endpointClaim = lu_claim_endpoint(path)
    guard endpointClaim >= 0 else {
      throw LockedUseError.unavailable("Another broker owns the authorization endpoint, or the endpoint is not protected.")
    }
    listener = lu_listen(path)
    guard listener >= 0 else {
      close(endpointClaim)
      throw LockedUseError.unavailable("Cannot create the authorization endpoint.")
    }
    DispatchQueue.global(qos: .userInitiated).async { [self] in
      while true {
        let fd = lu_accept(listener)
        if fd < 0 {
          if errno == EINTR { continue }
          return
        }
        // Each peer has a bounded read; arbitrary processes cannot mint grants.
        let trusted = lu_peer_matches(fd, appleRequirement, 0)
        log.notice("broker.peer trusted=\(trusted)")
        var requestedUID: uid_t = 0
        var approved: UInt8 = 0
        if trusted && lu_read(fd, &requestedUID, MemoryLayout<uid_t>.size), requestedUID == uid {
          mutex.lock()
          if !stopped, let pending {
            approved = grants.consume(nonce: pending.nonce, turn: pending.turn, session: uid,
              trustedPeer: true, now: ProcessInfo.processInfo.systemUptime) ? 1 : 0
            if approved == 1 { self.pending = nil }
          }
          mutex.unlock()
        }
        log.notice("broker.result approved=\(approved == 1)")
        _ = lu_write(fd, &approved, 1)
        close(fd)
      }
    }
  }

  func begin(turn: String) throws {
    mutex.lock(); defer { mutex.unlock() }
    guard !stopped else { throw LockedUseError.unavailable("The authorization broker stopped.") }
    pending = (try grants.begin(turn: turn, session: uid, guardianReady: true, now: ProcessInfo.processInfo.systemUptime), turn)
    log.notice("broker.grant pending")
  }
  func revoke() {
    mutex.lock(); defer { mutex.unlock() }
    grants.revoke(); pending = nil
  }
  func stop() {
    mutex.lock()
    if stopped { mutex.unlock(); return }
    stopped = true; grants.revoke(); pending = nil
    mutex.unlock()
    shutdown(listener, SHUT_RDWR); close(listener); unlink(path)
    close(endpointClaim)
  }
}
