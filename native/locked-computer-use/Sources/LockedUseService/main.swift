import AppKit
@preconcurrency import ApplicationServices
import LockedUseCore

@MainActor
func run() throws {
  // A dead parent must not kill the guardian before it secures the desktop.
  signal(SIGPIPE, SIG_IGN)
  let mode = CommandLine.arguments.dropFirst().first ?? "status"
  if mode == "status" {
    let config = try? Configuration()
    emit(["ok": true, "supported": config != nil && ScreenLock.available,
      "installed": config.map { Installer.installed($0) } ?? false,
      "accessibilityTrusted": AXIsProcessTrusted(), "screenLocked": screenLocked()])
    return
  }
  let config = try Configuration()
  if mode == "install" || mode == "remove" {
    try Installer.perform(mode, config: config)
    emit(["ok": true, "installed": Installer.installed(config)])
    return
  }
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  if mode == "guardian" {
    let guardian = Guardian(config: config)
    try guardian.start()
    DispatchQueue.global().async {
      while readLine() != nil {}
      DispatchQueue.main.async { guardian.finish() }
    }
    withExtendedLifetime(guardian) { RunLoop.main.run() }
    return
  }
  try config.verifyHost()
  if mode == "request-permission" {
    _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    emit(["ok": true, "accessibilityTrusted": AXIsProcessTrusted()])
    return
  }
  guard mode == "serve", ScreenLock.available, Installer.installed(config), AXIsProcessTrusted() else {
    throw LockedUseError.unavailable("Install Locked Computer Use and grant its Accessibility permission first.")
  }
  let runtime = try ServiceRuntime(config: config)
  runtime.start()
  withExtendedLifetime(runtime) { RunLoop.main.run() }
}

@MainActor
final class ServiceRuntime {
  private let broker: AuthorizationBroker
  private let desktop: DesktopAccess
  private let session: GuardedSession
  private let parent = getppid()
  private let defaults: UserDefaults
  private var timer: Timer?
  private var shuttingDown = false
  private var suppressed = false

  init(config: Configuration) throws {
    broker = try AuthorizationBroker(config: config)
    desktop = DesktopAccess(config: config, broker: broker)
    session = GuardedSession(system: desktop)
    // The helper bundle already owns this preferences domain. A suite with the
    // application's own identifier can return nil on macOS.
    defaults = .standard
    session.onAccessRevoked = { emit(["event": "interrupted"]) }
    desktop.onInterruption = { [weak self] in
      guard let self else { return }
      self.suppressed = true
      self.session.interrupt(.physicalInput)
      emit(["event": "interrupted"])
    }
  }

  private func lockEpisode() -> String {
    let dictionary = CGSessionCopyCurrentDictionary() as? [String: Any]
    return String(describing: dictionary?["CGSSessionScreenLockedTime"] ?? "unknown")
  }

  func start() {
    timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.check() }
    }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      while let line = readLine() {
        ServiceRunLoop.performAndWait { self?.handle(line) }
      }
      DispatchQueue.main.async { self?.stop() }
    }
  }

  private func check() {
    if getppid() != parent { shuttingDown = true; session.interrupt(.hostLost) }
    session.check(now: ProcessInfo.processInfo.systemUptime)
    if screenLockState() == false && !session.isGuarding {
      suppressed = false
      defaults.removeObject(forKey: "suppressedEpisode")
    }
    if suppressed && screenLocked() { defaults.set(lockEpisode(), forKey: "suppressedEpisode") }
    if shuttingDown && !session.isGuarding { broker.stop(); exit(0) }
  }

  private func stop() {
    shuttingDown = true
    session.end()
    broker.revoke()
    if !session.isGuarding { broker.stop(); exit(0) }
  }

  private func handle(_ line: String) {
    var id: String?
    do {
      guard !shuttingDown, line.utf8.count <= 4096, let data = line.data(using: .utf8),
            let request = try JSONSerialization.jsonObject(with: data) as? [String: String],
            let requestID = request["id"], let command = request["command"] else {
        throw LockedUseError.unavailable("Invalid locked-use request.")
      }
      id = requestID
      switch command {
      case "begin":
        if !screenLocked() && !session.isGuarding {
          suppressed = false; defaults.removeObject(forKey: "suppressedEpisode")
          session.check(now: ProcessInfo.processInfo.systemUptime)
        }
        guard !suppressed, !screenLocked() || defaults.string(forKey: "suppressedEpisode") != lockEpisode(),
              let turn = request["turn"], !turn.isEmpty else {
          throw LockedUseError.unavailable("Unlock your Mac manually before resuming Computer Use.")
        }
        do { try session.begin(turn: turn, now: ProcessInfo.processInfo.systemUptime) }
        catch {
          suppressed = true
          defaults.set(lockEpisode(), forKey: "suppressedEpisode")
          throw error
        }
      case "end":
        session.end()
        guard wait(until: { !self.session.isGuarding }, timeout: 3) else {
          throw LockedUseError.unavailable("Relocking is still in progress. The guardian remains active.")
        }
      default: throw LockedUseError.unavailable("Unknown locked-use request.")
      }
      emit(["id": requestID, "ok": true])
    } catch {
      emit(["id": id ?? "", "ok": false, "error": error.localizedDescription])
    }
  }
}

do { try run() }
catch { emit(["ok": false, "error": error.localizedDescription]); exit(1) }
