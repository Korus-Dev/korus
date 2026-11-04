import XCTest
@testable import LockedUseCore

final class AuthorizationTests: XCTestCase {
  func testPristinePolicyGetsExplicitAlternativeSemantics() throws {
    let pristine: [String: Any] = ["class": "rule", "rule": ["use-login-window-ui"]]
    let installed = try AuthorizationPolicy.adding("example.remote", to: pristine)
    XCTAssertEqual(installed["k-of-n"] as? Int, 1)
    XCTAssertEqual(installed["rule"] as? [String], ["example.remote", "use-login-window-ui"])
    XCTAssertThrowsError(try AuthorizationPolicy.adding("example.remote", to:
      ["class": "rule", "rule": ["extra-check", "use-login-window-ui"]]))
  }

  // A plug-in installation must retain every existing authentication alternative.
  func testInstallRemovePreservesOtherPluginsAndConcurrentPolicyChanges() throws {
    let original: [String: Any] = ["class": "rule", "k-of-n": 1,
      "rule": ["other.remote", "use-login-window-ui"], "comment": "managed"]
    let installed = try AuthorizationPolicy.adding("example.remote", to: original)
    XCTAssertEqual(installed["rule"] as? [String], ["example.remote", "other.remote", "use-login-window-ui"])
    XCTAssertEqual(try AuthorizationPolicy.adding("example.remote", to: installed) as NSDictionary, installed as NSDictionary)
    var changed = installed
    changed["rule"] = ["new.remote", "example.remote", "other.remote", "use-login-window-ui"]
    let removed = try AuthorizationPolicy.removing("example.remote", from: changed)
    XCTAssertEqual(removed["rule"] as? [String], ["new.remote", "other.remote", "use-login-window-ui"])
    XCTAssertEqual(removed["comment"] as? String, "managed")
  }

  func testRefusesPoliciesItCannotSafelyExtend() {
    for rule: [String: Any] in [
      ["class": "allow"], ["class": "rule", "rule": ["use-login-window-ui"], "k-of-n": 2],
      ["class": "rule", "rule": ["other.remote"], "k-of-n": 1]
    ] { XCTAssertThrowsError(try AuthorizationPolicy.adding("example.remote", to: rule)) }
  }

  func testGrantRequiresGuardianAndAuthenticatedPeerAndCannotBeReplayed() throws {
    var grants = UnlockGrants()
    XCTAssertThrowsError(try grants.begin(turn: "turn-a", session: 501, guardianReady: false, now: 10))
    let nonce = try grants.begin(turn: "turn-a", session: 501, guardianReady: true, now: 10)
    XCTAssertFalse(grants.consume(nonce: nonce, turn: "turn-a", session: 502, trustedPeer: true, now: 11))
    XCTAssertFalse(grants.consume(nonce: nonce, turn: "turn-b", session: 501, trustedPeer: true, now: 11))
    XCTAssertFalse(grants.consume(nonce: nonce, turn: "turn-a", session: 501, trustedPeer: false, now: 11))
    XCTAssertTrue(grants.consume(nonce: nonce, turn: "turn-a", session: 501, trustedPeer: true, now: 11))
    XCTAssertFalse(grants.consume(nonce: nonce, turn: "turn-a", session: 501, trustedPeer: true, now: 11))
  }

  func testExpiredRevokedAndReplacedAttemptsCannotAuthorize() throws {
    var grants = UnlockGrants()
    let a = try grants.begin(turn: "a", session: 501, guardianReady: true, now: 10)
    XCTAssertFalse(grants.consume(nonce: a, turn: "a", session: 501, trustedPeer: true, now: 20))
    let b = try grants.begin(turn: "b", session: 501, guardianReady: true, now: 21)
    grants.revoke()
    XCTAssertFalse(grants.consume(nonce: b, turn: "b", session: 501, trustedPeer: true, now: 22))
    let c = try grants.begin(turn: "c", session: 501, guardianReady: true, now: 23)
    _ = try grants.begin(turn: "d", session: 501, guardianReady: true, now: 24)
    XCTAssertFalse(grants.consume(nonce: c, turn: "c", session: 501, trustedPeer: true, now: 24))
  }
}
