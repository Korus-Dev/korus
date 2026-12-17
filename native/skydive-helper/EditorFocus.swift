import Foundation

enum EditorFocus {
  case confirmed, other, unavailable(Int32)
}

// Only an empty editor may be asked to focus. After writing, any mismatch stops submission.
func checkEditor(
  expected: String, sessionFailure: () -> String?, value: () -> String?,
  focus: () -> EditorFocus, requestFocus: () -> Int32,
  now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
  pause: () -> Void = { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.025)) }
) -> String? {
  let deadline = now() + 0.6
  var requested = false
  while true {
    if let failure = sessionFailure() { return failure }
    let state = focus()
    guard let draft = value() else { return "editor_value_unavailable" }
    guard draft == expected else { return expected.isEmpty ? "existing_draft" : "draft_changed_not_submitted" }
    let reason: String
    switch state {
    case .confirmed: return nil
    case .other: reason = "editor_focus_mismatch"
    case .unavailable(let code): reason = "editor_focus_unavailable_ax_\(code)"
    }
    guard expected.isEmpty, now() < deadline else { return reason }
    if !requested {
      let code = requestFocus()
      guard code == 0 else { return "editor_focus_request_failed_ax_\(code)" }
      requested = true
    }
    pause()
  }
}
