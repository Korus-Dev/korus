import XCTest
@testable import LockedUseCore

@MainActor
final class LoginScreenReadinessTests: XCTestCase {
  func testHiddenLoginFieldIsWaitedForAfterWakeAndVisibleFieldNeedsNoWake() throws {
    var clock = 0.0, wakes = 0
    var visible = false
    let find = { visible ? "password-field" : nil }
    let wake = { wakes += 1 }
    let poll = { clock += 0.1; visible = true }
    XCTAssertEqual(try LoginScreenReadiness.field(protected: { true }, find: find,
      wake: wake, now: { clock }, poll: poll), "password-field")
    XCTAssertEqual(wakes, 1)
    XCTAssertEqual(try LoginScreenReadiness.field(protected: { true }, find: find,
      wake: wake, now: { clock }, poll: poll), "password-field")
    XCTAssertEqual(wakes, 1)
  }

  func testMissingFieldTimesOutAndInterruptionRejectsAFieldThatAppearsAfterward() {
    for interrupted in [false, true] {
      var clock = 0.0, protected = true, polls = 0
      XCTAssertThrowsError(try LoginScreenReadiness.field(protected: { protected },
        find: { interrupted && polls > 0 ? "password-field" : nil }, wake: {},
        now: { clock }, poll: {
          polls += 1; clock += 1
          if interrupted { protected = false }
        }))
      XCTAssertEqual(polls, interrupted ? 1 : 2)
    }
  }
}
