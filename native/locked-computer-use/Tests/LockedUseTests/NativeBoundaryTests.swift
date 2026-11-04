import XCTest
import Darwin
import PluginProbe
import LockedUseIPC

final class NativeBoundaryTests: XCTestCase {
  func testEndpointClaimPreventsConcurrentBrokersAndRecoversOnlyOwnedSockets() throws {
    let path = "/tmp/lu-test-\(UUID().uuidString).sock"
    defer { unlink(path); unlink(path + ".lock") }
    let claim = lu_claim_endpoint(path)
    XCTAssertGreaterThanOrEqual(claim, 0)
    guard claim >= 0 else { return }
    XCTAssertEqual(lu_claim_endpoint(path), -1)
    let listener = lu_listen(path)
    XCTAssertGreaterThanOrEqual(listener, 0)
    close(listener); close(claim) // Simulates process death leaving the socket inode.
    let recovered = lu_claim_endpoint(path)
    XCTAssertGreaterThanOrEqual(recovered, 0)
    XCTAssertFalse(FileManager.default.fileExists(atPath: path))
    close(recovered)
    try Data("unrelated".utf8).write(to: URL(fileURLWithPath: path))
    XCTAssertEqual(lu_claim_endpoint(path), -1)
    XCTAssertEqual(try String(contentsOfFile: path, encoding: .utf8), "unrelated")
  }

  func testListenerStaysAvailableWhileIdleAndBoundsAcceptedPeers() throws {
    let path = "/tmp/lu-test-\(UUID().uuidString).sock"
    let listener = lu_listen(path)
    XCTAssertGreaterThanOrEqual(listener, 0)
    guard listener >= 0 else { return }
    defer { close(listener); unlink(path) }
    var timeout = timeval(), size = socklen_t(MemoryLayout<timeval>.size)
    XCTAssertEqual(getsockopt(listener, SOL_SOCKET, SO_RCVTIMEO, &timeout, &size), 0)
    XCTAssertEqual(timeout.tv_sec, 0)
    XCTAssertEqual(timeout.tv_usec, 0)
    let client = lu_connect(path)
    XCTAssertGreaterThanOrEqual(client, 0)
    guard client >= 0 else { return }
    defer { close(client) }
    let peer = lu_accept(listener)
    XCTAssertGreaterThanOrEqual(peer, 0)
    guard peer >= 0 else { return }
    defer { close(peer) }
    XCTAssertEqual(getsockopt(peer, SOL_SOCKET, SO_RCVTIMEO, &timeout, &size), 0)
    XCTAssertGreaterThan(timeout.tv_usec, 0)
  }

  func testAuthorizationEngineReceivesDenyWithoutASessionBoundRequest() {
    XCTAssertEqual(plugin_rejects_unbound_request(), 0)
  }

  func testPasswordRequestsIncludingEmptyInputNeverReachTheAutomationGrant() {
    for inHint: Int32 in [0, 1] {
      XCTAssertEqual(plugin_rejects_password_request(0, inHint), 0)
      XCTAssertEqual(plugin_rejects_password_request(1, inHint), 0)
    }
  }

  func testSocketAccessDoesNotEstablishPeerTrust() throws {
    var descriptors: [Int32] = [-1, -1]
    XCTAssertEqual(socketpair(AF_UNIX, SOCK_STREAM, 0, &descriptors), 0)
    defer { close(descriptors[0]); close(descriptors[1]) }
    XCTAssertFalse(lu_peer_matches(descriptors[0], "anchor apple and identifier \"com.apple.SecurityAgentHelper.arm64\"", uid_t.max))
    XCTAssertFalse(lu_process_matches(getpid(), "anchor apple and identifier \"com.apple.SecurityAgentHelper.arm64\""))
  }
}
