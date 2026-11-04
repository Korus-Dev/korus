import Foundation

@MainActor
public enum LoginScreenReadiness {
  public static func field<Field>(protected: () -> Bool, find: () -> Field?, wake: () throws -> Void,
    now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
    poll: () -> Void = { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01)) }) throws -> Field {
    guard protected() else { throw LockedUseError.unavailable("The guardian stopped.") }
    if let field = find() { return field }
    // The lock can remain active after its idle timer hides the login UI.
    // Wake once, then wait for observable readiness without submitting input.
    try wake()
    let deadline = now() + 2
    while protected() && now() < deadline {
      if let field = find() { return field }
      poll()
    }
    throw LockedUseError.unavailable("The login screen did not become ready. Unlock your Mac manually.")
  }
}
