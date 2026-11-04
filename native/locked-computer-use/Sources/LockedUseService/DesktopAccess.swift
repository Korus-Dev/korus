import AppKit
import ApplicationServices
import IOKit.pwr_mgt
import LockedUseCore
import os

@MainActor
final class DesktopAccess: GuardedSystem {
  let config: Configuration
  let broker: AuthorizationBroker
  var onInterruption: (() -> Void)?
  private var guardian: Process?
  private var guardianInput: Pipe?
  private var guardianReady = false
  private var expectedExit = false
  private let log = Logger(subsystem: "LockedComputerUse", category: "desktop")
  var locked: Bool { screenLocked() }
  var stateKnown: Bool { screenLockState() != nil }

  init(config: Configuration, broker: AuthorizationBroker) { self.config = config; self.broker = broker }

  func cover() throws {
    guard guardian == nil, let executable = config.bundle.executableURL else {
      throw LockedUseError.unavailable("The guardian is unavailable.")
    }
    let process = Process(), output = Pipe(), input = Pipe()
    guardianReady = false; expectedExit = false
    process.executableURL = executable; process.arguments = ["guardian"]
    process.standardOutput = output; process.standardInput = input; process.standardError = FileHandle.standardError
    guardian = process; guardianInput = input
    process.terminationHandler = { [weak self] ended in
      DispatchQueue.main.async { [weak self] in
        guard let self, self.guardian === ended else { return }
        self.guardianReady = false
        if !self.expectedExit { self.broker.revoke(); ScreenLock.lock(); self.onInterruption?() }
      }
    }
    try process.run()
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      var buffer = Data()
      while true {
        let chunk = output.fileHandleForReading.availableData
        if chunk.isEmpty { return }
        buffer.append(chunk)
        while let newline = buffer.firstIndex(of: 10) {
          let line = buffer.prefix(upTo: newline); buffer.removeSubrange(...newline)
          let event = (try? JSONSerialization.jsonObject(with: line)) as? [String: String]
          let name = event?["event"]
          DispatchQueue.main.async { [weak self] in
            guard let self, self.guardian === process else { return }
            if name == "ready" { self.guardianReady = true }
            if name == "interrupted" { self.guardianReady = false; self.broker.revoke(); self.onInterruption?() }
          }
        }
      }
    }
    guard wait(until: { self.guardianReady || !process.isRunning }, timeout: 3), guardianReady else {
      lock()
      throw LockedUseError.unavailable("The guardian could not protect the displays.")
    }
  }

  func unlock(turn: String) throws {
    guard guardianReady, guardian?.isRunning == true else { throw LockedUseError.unavailable("The guardian stopped.") }
    defer { broker.revoke() }
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.loginwindow").first else {
      throw LockedUseError.unavailable("The macOS lock screen is unavailable.")
    }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    var wakeAssertion = IOPMAssertionID(kIOPMNullAssertionID)
    defer { if wakeAssertion != kIOPMNullAssertionID { IOPMAssertionRelease(wakeAssertion) } }
    let field = try LoginScreenReadiness.field(
      protected: { self.guardianReady && self.guardian?.isRunning == true && self.stateKnown && self.locked },
      find: { self.findPasswordField(root) },
      wake: {
        let status = IOPMAssertionDeclareUserActivity("Guarded Computer Use" as CFString,
          kIOPMUserActiveLocal, &wakeAssertion)
        self.log.notice("desktop.wake status=\(status)")
        guard status == kIOReturnSuccess else {
          throw LockedUseError.unavailable("The display could not wake for Computer Use.")
        }
      })
    log.notice("desktop.loginField ready")
    // No login password is read, retained or supplied. The installed authorization
    // mechanism decides this one pending attempt when loginwindow submits it.
    guard AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else {
      throw LockedUseError.unavailable("The login screen cannot accept the authorization request.")
    }
    guard guardianReady, guardian?.isRunning == true, stateKnown, locked else {
      throw LockedUseError.unavailable("The guarded unlock was interrupted.")
    }
    // Start the short-lived grant only once the login UI can accept the request.
    try broker.begin(turn: turn)
    let source = CGEventSource(stateID: .privateState)
    CGEvent(keyboardEventSource: source, virtualKey: 36, keyDown: true)?.postToPid(app.processIdentifier)
    CGEvent(keyboardEventSource: source, virtualKey: 36, keyDown: false)?.postToPid(app.processIdentifier)
    guard wait(until: { !self.locked || !self.guardianReady }, timeout: 4), guardianReady, !locked else {
      throw LockedUseError.unavailable("The Mac did not authorize locked Computer Use. Unlock it manually.")
    }
    log.notice("desktop.unlock confirmed")
  }

  func lock() {
    broker.revoke()
    ScreenLock.lock()
  }

  func uncover() throws {
    guard screenLockState() == true else { return }
    expectedExit = true
    try? guardianInput?.fileHandleForWriting.close()
    guardianInput = nil
    if let guardian, !wait(until: { !guardian.isRunning }, timeout: 7) {
      throw LockedUseError.unavailable("The guardian is still securing the desktop.")
    }
    guardian = nil
    guardianReady = false
  }

  private func findPasswordField(_ root: AXUIElement) -> AXUIElement? {
    var queue = [root], visited = 0
    while !queue.isEmpty && visited < 400 {
      let element = queue.removeFirst(); visited += 1
      var identifier: CFTypeRef?
      if AXUIElementCopyAttributeValue(element, kAXIdentifierAttribute as CFString, &identifier) == .success,
         identifier as? String == "UserPasswordTextField" { return element }
      var children: CFTypeRef?
      if AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &children) == .success,
         let elements = children as? [AXUIElement] { queue.append(contentsOf: elements.prefix(400 - visited)) }
    }
    return nil
  }
}

@MainActor
@discardableResult
func wait(until condition: () -> Bool, timeout: TimeInterval) -> Bool {
  let deadline = ProcessInfo.processInfo.systemUptime + timeout
  while !condition() && ProcessInfo.processInfo.systemUptime < deadline {
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
  }
  return condition()
}
