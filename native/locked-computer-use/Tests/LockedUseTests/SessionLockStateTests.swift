import XCTest
@testable import LockedUseCore

final class SessionLockStateTests: XCTestCase {
  func testUnlockedConsoleSessionOmitsLockedKey() {
    let unlocked: [String: Any] = ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true]
    XCTAssertEqual(SessionLockState.read(unlocked), false)
    var locked = unlocked
    locked["CGSSessionScreenIsLocked"] = true
    XCTAssertEqual(SessionLockState.read(locked), true)
    locked["CGSSessionScreenIsLocked"] = false
    XCTAssertEqual(SessionLockState.read(locked), false)
  }

  func testMissingInvalidAndInactiveSessionsRemainUnknown() {
    XCTAssertNil(SessionLockState.read(nil))
    XCTAssertNil(SessionLockState.read([:]))
    XCTAssertNil(SessionLockState.read(["kCGSSessionOnConsoleKey": false, "kCGSessionLoginDoneKey": true]))
    XCTAssertNil(SessionLockState.read(["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": false]))
    XCTAssertNil(SessionLockState.read(["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true,
      "CGSSessionScreenIsLocked": "invalid"]))
  }
}
