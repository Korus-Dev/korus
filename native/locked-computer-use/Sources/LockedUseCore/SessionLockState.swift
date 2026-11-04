import Foundation

public enum SessionLockState {
  public static func read(_ session: [String: Any]?) -> Bool? {
    guard let session else { return nil }
    if let value = session["CGSSessionScreenIsLocked"] { return value as? Bool }
    // macOS omits this private key for an unlocked, fully logged-in console
    // session. A missing session or an inactive session remains unknown.
    guard session["kCGSSessionOnConsoleKey"] as? Bool == true,
          session["kCGSessionLoginDoneKey"] as? Bool == true else { return nil }
    return false
  }
}
