@preconcurrency import AppKit
@preconcurrency import CoreGraphics
import ApplicationServices
import LockedUseCore
import LockedUseIPC

@MainActor
final class Guardian {
  private var windows: [NSWindow] = []
  private var tap: CFMachPort?
  private var timer: Timer?
  private var observer: NSObjectProtocol?
  private var interrupted = false
  private var finishRequested = false
  private var settleAfter: TimeInterval = 0
  private let parent = getppid()
  private let deadline = ProcessInfo.processInfo.systemUptime + 35
  private let config: Configuration

  init(config: Configuration) { self.config = config }

  func start() throws {
    guard ScreenLock.available, lu_process_matches(parent, config.serviceRequirement) else {
      throw LockedUseError.unavailable("The guardian requires its signed broker and macOS locking support.")
    }
    let types: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .leftMouseUp,
      .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .mouseMoved,
      .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
    let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    let pointer = Unmanaged.passUnretained(self).toOpaque()
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
      options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, pointer in
        MainActor.assumeIsolated {
          let guardian = Unmanaged<Guardian>.fromOpaque(pointer!).takeUnretainedValue()
          if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            guardian.interrupt()
            if let tap = guardian.tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return nil
          }
          // Input from the broker is solely used to submit loginwindow's authorization
          // request. Other global input, including synthetic input, ends the lease.
          let source = pid_t(event.getIntegerValueField(.eventSourceUnixProcessID))
          if !guardian.interrupted && source == guardian.parent { return Unmanaged.passUnretained(event) }
          guardian.interrupt()
          return nil
        }
      }, userInfo: pointer) else {
      throw LockedUseError.unavailable("Grant Accessibility permission to Locked Computer Use before enabling it.")
    }
    self.tap = tap
    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    try cover()
    observer = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
      object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.interrupt(); try? self?.cover() }
      }
    timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.check() }
    }
    emit(["event": "ready"])
  }

  private func cover() throws {
    guard !NSScreen.screens.isEmpty else { throw LockedUseError.unavailable("No display can be protected.") }
    let replacement = NSScreen.screens.map { screen in
      let window = NSWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
      window.canBecomeVisibleWithoutLogin = true
      window.level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()) + 1)
      window.backgroundColor = .black
      window.isOpaque = true
      window.sharingType = .none
      window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
      window.canHide = false
      let label = NSTextField(labelWithString: "\(config.name) is using your Mac\nPress a key or click to return to the lock screen.")
      label.textColor = .white; label.alignment = .center
      label.font = .systemFont(ofSize: 22, weight: .medium)
      label.frame = CGRect(x: 30, y: screen.frame.height / 2 - 40, width: screen.frame.width - 60, height: 100)
      window.contentView?.addSubview(label)
      window.orderFrontRegardless()
      window.displayIfNeeded()
      return window
    }
    for window in windows { window.orderOut(nil) }
    windows = replacement
  }

  func interrupt(notifyBroker: Bool = true) {
    if !interrupted {
      interrupted = true
      // Keep covering through the entire pending authorization window, including
      // an approval already in flight when physical input arrives.
      settleAfter = ProcessInfo.processInfo.systemUptime + 5
      if notifyBroker { emit(["event": "interrupted"]) }
    }
    if screenLockState() != true { ScreenLock.lock() }
  }

  func finish() { finishRequested = true; interrupt(notifyBroker: false) }

  private func check() {
    if getppid() != parent { finish() }
    if ProcessInfo.processInfo.systemUptime >= deadline { interrupt(); finish() }
    if interrupted {
      if screenLockState() != true { ScreenLock.lock() }
      if finishRequested && ProcessInfo.processInfo.systemUptime >= settleAfter && screenLockState() == true {
        for window in windows { window.orderOut(nil) }
        if let tap { CGEvent.tapEnable(tap: tap, enable: false) }
        emit(["event": "locked"])
        exit(0)
      }
    }
  }
}


@MainActor
func emit(_ value: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys) else { return }
  try? FileHandle.standardOutput.write(contentsOf: data + Data([10]))
}
