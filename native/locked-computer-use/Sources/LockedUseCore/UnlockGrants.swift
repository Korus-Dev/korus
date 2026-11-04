import Foundation

/// Access is per attempt, not a persistent boolean. Callers supply monotonic time.
public struct UnlockGrants {
  private struct Attempt {
    let nonce: String
    let turn: String
    let session: UInt32
    let expires: TimeInterval
  }
  private var pending: Attempt?
  public init() {}

  public mutating func begin(turn: String, session: UInt32, guardianReady: Bool, now: TimeInterval) throws -> String {
    pending = nil
    guard guardianReady, !turn.isEmpty, session > 0, now.isFinite else {
      throw LockedUseError.unavailable("An active turn and ready guardian are required.")
    }
    let nonce = UUID().uuidString
    pending = Attempt(nonce: nonce, turn: turn, session: session, expires: now + 5)
    return nonce
  }

  public mutating func consume(nonce: String, turn: String, session: UInt32, trustedPeer: Bool, now: TimeInterval) -> Bool {
    guard let attempt = pending else { return false }
    guard now.isFinite, now < attempt.expires else { pending = nil; return false }
    guard trustedPeer, nonce == attempt.nonce, turn == attempt.turn, session == attempt.session else { return false }
    pending = nil
    return true
  }

  public mutating func revoke() { pending = nil }
}
