// Accessibility routines adapted from 1510207073/skydive-bridge (6ace448), MIT.
// See licenses/skydive-bridge-MIT.txt. One process per handoff, controlled by Korus over stdin.
import AppKit
import ApplicationServices
import Security

func reply(_ state: String) {
  print(state)
  fflush(stdout)
}
func fail(_ code: String) -> Never { reply(code); exit(1) }
func cancelled() -> Bool {
  // Until submission the only subsequent command is Stop. EOF also cancels.
  var fd = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
  return poll(&fd, 1, 0) != 0
}

let bundleID = "com.openai.sky.dive"
let location = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
  ".codex/skydive/Skydive.app")
let spec =
  #"anchor apple generic and identifier "com.openai.sky.dive" and certificate leaf[subject.OU] = "2DC432GLL2""#
var constraint: SecRequirement?
guard SecRequirementCreateWithString(spec as CFString, [], &constraint) == errSecSuccess,
  let requirement = constraint
else { fail("certificate_check_unavailable") }
func installedApp() -> Bool {
  var code: SecStaticCode?
  return Bundle(url: location)?.bundleIdentifier == bundleID
    && SecStaticCodeCreateWithPath(location as CFURL, [], &code) == errSecSuccess
    && code.map { SecStaticCodeCheckValidity($0, [], requirement) == errSecSuccess } == true
}
func foreground() -> pid_t {
  RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.015))
  return NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
}
func bringForward(_ a: NSRunningApplication) {
  if foreground() == a.processIdentifier { return }
  _ = AXUIElementSetAttributeValue(appRoot(a), "AXFrontmost" as CFString, kCFBooleanTrue)
  for _ in 0..<12 {
    if foreground() == a.processIdentifier { return }
    usleep(50000)
  }
}
func get(_ e: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(e, key as CFString, &value) == .success else { return nil }
  return value
}
func string(_ e: AXUIElement, _ key: String) -> String { get(e, key) as? String ?? "" }
func appRoot(_ app: NSRunningApplication) -> AXUIElement {
  let element = AXUIElementCreateApplication(app.processIdentifier)
  AXUIElementSetMessagingTimeout(element, 0.45)
  return element
}
func walk(_ root: AXUIElement, limit: Int = 90, _ matches: (AXUIElement) -> Bool) -> AXUIElement? {
  var queue = [root]
  var i = 0
  while i < queue.count && i < limit {
    let e = queue[i]
    i += 1
    if matches(e) { return e }
    if queue.count < limit, let nodes = get(e, "AXChildren") as? [AXUIElement] {
      queue.append(contentsOf: nodes.prefix(limit - queue.count))
    }
  }
  return nil
}
func verifyApp(_ app: NSRunningApplication) {
  guard app.bundleIdentifier == bundleID,
    app.bundleURL?.standardizedFileURL == location.standardizedFileURL
  else { fail("unexpected_skydive_app") }
  var code: SecCode?
  guard
    SecCodeCopyGuestWithAttributes(
      nil, [kSecGuestAttributePid: app.processIdentifier] as CFDictionary, [], &code)
      == errSecSuccess,
    let code, SecCodeCheckValidity(code, [], requirement) == errSecSuccess
  else { fail("unverified_skydive_signature") }
}
func current() -> NSRunningApplication? {
  let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
  if apps.count > 1 { fail("ambiguous_skydive_instances") }
  if let a = apps.first { verifyApp(a) }
  return apps.first
}
func launcher(_ root: AXUIElement) -> AXUIElement? {
  guard let windows = get(root, "AXWindows") as? [AXUIElement] else { fail("window_query_failed") }
  return windows.first { string($0, "AXTitle") == "Skydive Launcher" }
}
func isEditor(_ e: AXUIElement) -> Bool {
  string(e, "AXRole") == "AXTextArea"
    && (string(e, "AXDescription") == "Instructions"
      || string(e, "AXPlaceholderValue") == "Control computer")
}
func editor(_ root: AXUIElement, _ w: AXUIElement) -> AXUIElement? {
  if let f = get(root, "AXFocusedUIElement") {
    let e = f as! AXUIElement
    if isEditor(e), let win = get(e, "AXWindow"), CFEqual(win, w) { return e }
  }
  return walk(w, isEditor)
}
func stopButton(_ w: AXUIElement) -> AXUIElement? {
  walk(w) {
    string($0, "AXRole") == "AXButton"
      && [string($0, "AXDescription"), string($0, "AXTitle")].contains("Stop Skydive")
  }
}
func working(_ w: AXUIElement) -> Bool {
  walk(w) { [string($0, "AXDescription"), string($0, "AXTitle")].contains("Working") } != nil
}
func voice(_ w: AXUIElement) -> Bool {
  walk(w) { e in
    let names = [string(e, "AXDescription"), string(e, "AXTitle")]
    return names.contains {
      ["Listening", "Mute", "Mute microphone", "Stop listening", "Disconnect voice"].contains($0)
    }
  } != nil
}
func busyReason(_ window: AXUIElement) -> String? {
  if working(window) { return "skydive_working" }
  if voice(window) { return "skydive_voice_active" }
  return nil
}

func matches(_ app: NSRunningApplication, _ expected: String) -> Bool {
  if expected.isEmpty { return false }
  let root = appRoot(app)
  guard let window = get(root, "AXFocusedWindow") ?? get(root, "AXMainWindow") else { fail("no_target_window") }
  return walk(window as! AXUIElement, limit: 750) { e in
    guard !["AXSecureTextField", "AXPasswordField"].contains(string(e, "AXSubrole")),
      ["AXStaticText", "AXButton", "AXTextField", "AXTextArea", "AXWindow", "AXHeading"].contains(string(e, "AXRole"))
    else { return false }
    return ["AXTitle", "AXValue"].contains { string(e, $0).contains(expected) }
  } != nil
}

guard let line = readLine(),
  let input = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: String],
  let bundle = input["app"], !bundle.isEmpty, bundle != bundleID,
  let text = input["text"], !text.isEmpty, text.utf8.count < 8192
else { fail("invalid_request") }
let expected = input["expected"] ?? ""
guard installedApp() else { fail("setup_skydive_in_chatgpt_first") }
guard AXIsProcessTrusted() else { fail("accessibility_required") }
let lockPath = FileManager.default.temporaryDirectory.appendingPathComponent("app-skydive-helper.lock").path
let lock = Darwin.open(lockPath, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
guard lock >= 0, flock(lock, LOCK_EX | LOCK_NB) == 0 else { fail("skydive_busy") }
if let app = current(), let window = launcher(appRoot(app)) {
  if let reason = busyReason(window) { fail(reason) }
  if let field = editor(appRoot(app), window) {
    guard let draft = get(field, "AXValue") as? String else { fail("editor_value_unavailable") }
    if !draft.isEmpty { fail("existing_draft") }
  }
}
let targets = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).filter { $0.activationPolicy == .regular }
guard targets.count == 1, let target = targets.first else { fail("open_one_target_app_first") }
guard !cancelled() else { fail("cancelled_before_submit") }
bringForward(target)
guard foreground() == target.processIdentifier, !target.isTerminated else { fail("target_not_foreground") }
let targetRoot = appRoot(target)
guard get(targetRoot, "AXFocusedWindow") != nil || get(targetRoot, "AXMainWindow") != nil else { fail("no_target_window") }
if matches(target, expected) { fail("expected_text_already_present") }
guard !cancelled(), foreground() == target.processIdentifier else { fail("target_not_foreground") }

// Ask Launch Services to reopen the installed app, equivalent to selecting its Dock icon.
let launch = Process()
launch.executableURL = URL(fileURLWithPath: "/usr/bin/open")
launch.arguments = [location.path]
do {
  try launch.run()
  launch.waitUntilExit()
} catch { fail("open_failed") }
guard launch.terminationStatus == 0 else { fail("open_failed") }
for _ in 0..<45 {
  if cancelled() { fail("cancelled_before_submit") }
  usleep(100000)
  RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
  guard let a = current(), foreground() == a.processIdentifier, let w = launcher(appRoot(a)) else {
    continue
  }
  let root = appRoot(a)
  if target.isTerminated { fail("target_changed") }
  if let reason = busyReason(w) { fail(reason) }
  guard let field = editor(root, w) else { continue }
  func confirmEditor(_ expected: String) {
    let failure = checkEditor(
      expected: expected,
      sessionFailure: {
        if expected.isEmpty && cancelled() { return "cancelled_before_submit" }
        if target.isTerminated { return "target_changed" }
        if a.isTerminated { return "skydive_terminated" }
        if !AXIsProcessTrusted() { return "accessibility_required" }
        if foreground() != a.processIdentifier { return "skydive_not_foreground" }
        return busyReason(w)
      },
      value: { get(field, "AXValue") as? String },
      focus: {
        var focused: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(root, "AXFocusedUIElement" as CFString, &focused)
        guard result == .success, let focused else { return .unavailable(result.rawValue) }
        return CFEqual(field, focused) ? .confirmed : .other
      },
      requestFocus: {
        if get(field, "AXFocused") as? Bool == true { return 0 }
        return AXUIElementSetAttributeValue(field, "AXFocused" as CFString, kCFBooleanTrue).rawValue
      })
    if let failure { fail(failure) }
  }
  confirmEditor("")
  if cancelled() { fail("cancelled_before_submit") }
  guard AXUIElementSetAttributeValue(field, "AXValue" as CFString, text as CFString) == .success
  else { fail("cannot_set_prompt") }
  usleep(150000)
  confirmEditor(text)
  if cancelled() {
    _ = AXUIElementSetAttributeValue(field, "AXValue" as CFString, "" as CFString)
    fail("cancelled_before_submit")
  }
  // Only Return goes to this PID. No pasteboard, global keystroke, or mouse movement.
  for down in [true, false] {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: down) else {
      fail("return_unavailable")
    }
    event.flags = []
    event.postToPid(a.processIdentifier)
    usleep(30000)
  }

  reply("submitted")
  while let command = readLine() {
    guard !a.isTerminated, !target.isTerminated, AXIsProcessTrusted() else { fail("session_changed") }
    guard let window = launcher(root) else {
      if command == "stop" { exit(0) }
      reply(matches(target, expected) ? "verified" : "idle")
      continue
    }
    if voice(window) { fail("manual_takeover") }
    let active = working(window)
    let draft = editor(root, window).flatMap { get($0, "AXValue") as? String }
    if let draft, !draft.isEmpty && draft != text { fail("manual_takeover") }
    if command == "stop" {
      if active, let button = stopButton(window) {
        _ = AXUIElementPerformAction(button, "AXPress" as CFString)
      }
      exit(0)
    }
    if active { reply("working") }
    else if draft != "" { reply("waiting") }
    else { reply(matches(target, expected) ? "verified" : "idle") }
  }
  exit(0)
}
fail("skydive_editor_unavailable")
