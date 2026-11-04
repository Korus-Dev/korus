import Foundation

public enum LockedUseError: Error, LocalizedError {
  case unavailable(String)
  public var errorDescription: String? {
    switch self { case .unavailable(let message): return message }
  }
}

/// Only extends the standard alternatives policy. Unknown policies are never rewritten.
public enum AuthorizationPolicy {
  private static func alternatives(_ policy: [String: Any]) throws -> [String] {
    guard policy["class"] as? String == "rule",
          let rules = policy["rule"] as? [String],
          policy["k-of-n"] as? Int == 1 || (policy["k-of-n"] == nil && rules.count == 1),
          rules.contains("use-login-window-ui") || rules.contains("authenticate-session-owner-or-admin")
    else { throw LockedUseError.unavailable("The screen-unlock policy is customized and cannot be safely extended.") }
    return rules
  }

  public static func adding(_ name: String, to policy: [String: Any]) throws -> [String: Any] {
    var rules = try alternatives(policy)
    if !rules.contains(name) { rules.insert(name, at: 0) }
    var result = policy
    result["rule"] = rules
    result["k-of-n"] = 1
    return result
  }

  public static func removing(_ name: String, from policy: [String: Any]) throws -> [String: Any] {
    let rules = try alternatives(policy)
    var result = policy
    result["rule"] = rules.filter { $0 != name }
    return result
  }
}
