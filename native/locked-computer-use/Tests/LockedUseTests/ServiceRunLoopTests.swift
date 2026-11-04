import XCTest
@testable import LockedUseCore

final class ServiceRunLoopTests: XCTestCase {
  @MainActor private final class Readiness { var ready = false }

  func testGuardianReadinessCanArriveWhileARequestWaitsAndReaderRemainsSerialized() async {
    let completed = expectation(description: "request and reader completed")
    let requestFinished = DispatchSemaphore(value: 0)
    DispatchQueue.global().async {
      ServiceRunLoop.performAndWait {
        let state = Readiness()
        // Guardian pipe events are delivered on the main queue while the request
        // waits for protection. A main-queue request must not starve those events.
        DispatchQueue.main.async { state.ready = true }
        let deadline = Date(timeIntervalSinceNow: 0.3)
        while !state.ready && Date() < deadline {
          RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
        }
        XCTAssertTrue(state.ready, "Guardian readiness was starved by request dispatch")
        requestFinished.signal()
      }
      XCTAssertEqual(requestFinished.wait(timeout: .now()), .success, "Reader resumed before the request finished")
      completed.fulfill()
    }
    await fulfillment(of: [completed], timeout: 2)
  }
}
