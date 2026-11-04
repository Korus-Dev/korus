import XCTest
@testable import LockedUseCore

@MainActor
final class GuardedSessionTests: XCTestCase {
  func testWaitingForGuardianExitDoesNotRelockAnAlreadyLockedSessionButCatchesLateUnlock() throws {
    let system = FakeGuard()
    let session = GuardedSession(system: system)
    try session.begin(turn: "turn", now: 1)
    system.uncoverWorks = false
    session.end()
    session.check(now: 2)
    XCTAssertEqual(system.events.filter { $0 == "lock" }.count, 1)
    XCTAssertTrue(session.isGuarding)
    system.locked = false // A late approval still must be relocked.
    session.check(now: 3)
    XCTAssertTrue(system.locked)
    XCTAssertEqual(system.events.filter { $0 == "lock" }.count, 2)
    system.uncoverWorks = true
    session.check(now: 4)
    XCTAssertFalse(session.isGuarding)
    XCTAssertEqual(system.events.filter { $0 == "lock" }.count, 2)
  }

  func testWatchdogAllowsPendingUnlockButStillEnforcesItsDeadline() throws {
    let system = FakeGuard()
    let session = GuardedSession(system: system)
    system.duringUnlock = { session.check(now: 2) }
    try session.begin(turn: "turn", now: 1)
    XCTAssertTrue(session.canOperate(turn: "turn", now: 3))
    session.end()
    system.duringUnlock = { session.check(now: 40) }
    XCTAssertThrowsError(try session.begin(turn: "next", now: 4))
    XCTAssertTrue(system.locked)
    XCTAssertFalse(session.isGuarding)
  }

  func testPhysicalInputDuringPendingUnlockKeepsCoverUntilLateUnlockIsRelocked() {
    let system = FakeGuard()
    let session = GuardedSession(system: system)
    system.duringUnlock = { session.interrupt(.physicalInput) }
    XCTAssertThrowsError(try session.begin(turn: "turn", now: 1))
    XCTAssertTrue(system.locked)
    // The session was still locked when input arrived; only the late unlock
    // needs a new OS lock request.
    XCTAssertEqual(system.events, ["cover", "unlock", "lock", "uncover"])
  }

  func testUnknownLockStateNeverReleasesProtection() throws {
    let system = FakeGuard()
    let session = GuardedSession(system: system)
    try session.begin(turn: "turn", now: 1)
    system.stateKnown = false
    session.end()
    XCTAssertTrue(session.isGuarding)
    XCTAssertFalse(system.events.contains("uncover"))
    system.stateKnown = true
    session.check(now: 2)
    XCTAssertFalse(session.isGuarding)
  }
  func testDesktopAccessRequiresCoverAndRelocksBeforeRemovingIt() throws {
    let system = FakeGuard()
    let session = GuardedSession(system: system)
    try session.begin(turn: "turn", now: 1)
    XCTAssertEqual(system.events, ["cover", "unlock"])
    XCTAssertTrue(session.canOperate(turn: "turn", now: 2))
    session.end()
    XCTAssertEqual(system.events, ["cover", "unlock", "lock", "uncover"])
    XCTAssertFalse(session.canOperate(turn: "turn", now: 3))
  }

  func testFailedCoverNeverUnlocksAndFailedRelockNeverUncovers() {
    let system = FakeGuard()
    let session = GuardedSession(system: system)
    system.coverWorks = false
    XCTAssertThrowsError(try session.begin(turn: "turn", now: 1))
    XCTAssertFalse(system.events.contains("unlock"))
    XCTAssertTrue(system.locked)
    system.events = []
    system.coverWorks = true
    XCTAssertNoThrow(try session.begin(turn: "turn", now: 2))
    system.lockWorks = false
    session.end()
    XCTAssertFalse(system.events.contains("uncover"))
    XCTAssertFalse(session.canOperate(turn: "turn", now: 3))
    system.lockWorks = true
    session.check(now: 4)
    XCTAssertEqual(system.events.last, "uncover")
  }

  func testInputAndFailureSuppressUnlockUntilManualUnlock() throws {
    for reason in [GuardedSession.Interruption.physicalInput, .guardianLost, .hostLost, .displayChanged] {
      let system = FakeGuard()
      let session = GuardedSession(system: system)
      try session.begin(turn: "turn", now: 1)
      session.interrupt(reason)
      XCTAssertThrowsError(try session.begin(turn: "next", now: 2))
      XCTAssertTrue(system.locked)
      system.locked = false // An observed manual unlock clears suppression.
      session.check(now: 3)
      system.locked = true
      XCTAssertNoThrow(try session.begin(turn: "next", now: 4))
    }
  }

  func testDeadlineAndWrongTurnNeverLeaveAccessAlive() throws {
    let system = FakeGuard()
    let session = GuardedSession(system: system)
    var revokedWhileCovered = false
    session.onAccessRevoked = { revokedWhileCovered = session.isGuarding }
    try session.begin(turn: "turn", now: 10)
    XCTAssertFalse(session.canOperate(turn: "other", now: 11))
    session.check(now: 41)
    XCTAssertTrue(revokedWhileCovered)
    XCTAssertTrue(system.locked)
    XCTAssertFalse(session.canOperate(turn: "turn", now: 41))
  }
}

@MainActor
private final class FakeGuard: GuardedSystem {
  var stateKnown = true
  var duringUnlock: (() -> Void)?
  var locked = true
  var coverWorks = true
  var lockWorks = true
  var uncoverWorks = true
  var events: [String] = []
  func cover() throws {
    events.append("cover")
    if !coverWorks { throw LockedUseError.unavailable("no guardian") }
  }
  func unlock(turn: String) throws { events.append("unlock"); duringUnlock?(); locked = false }
  func lock() { events.append("lock"); if lockWorks { locked = true } }
  func uncover() throws {
    events.append("uncover")
    if !uncoverWorks { throw LockedUseError.unavailable("guardian still running") }
  }
}
