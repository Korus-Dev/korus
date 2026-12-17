// Offline: swiftc EditorFocus.swift tests/main.swift -o /tmp/test-editor && /tmp/test-editor
// No AppKit, launcher, prompt writing or keyboard input in this executable.
var time = 0.0
var requests = 0
var focus = EditorFocus.other
var draft: String? = ""
var blocked: String?
var requestError: Int32 = 0

func check(_ expected: String = "", afterPoll: () -> Void = {}) -> String? {
  time = 0
  requests = 0
  return checkEditor(
    expected: expected, sessionFailure: { blocked }, value: { draft }, focus: { focus },
    requestFocus: { requests += 1; return requestError }, now: { time },
    pause: { time += 0.05; precondition(time < 1); afterPoll() })
}

// The editor can appear well before it receives focus. Ask once and wait for confirmation.
precondition(check { if time >= 0.25 { focus = .confirmed } } == nil && requests == 1)
precondition(check() == nil && time == 0 && requests == 0)
focus = .other
precondition(check() == "editor_focus_mismatch" && time > 0 && requests == 1)
focus = .unavailable(-25212)
precondition(check() == "editor_focus_unavailable_ax_-25212")
requestError = -25205
precondition(check() == "editor_focus_request_failed_ax_-25205")
requestError = 0

// A safety change during the wait wins even if focus arrives in the same poll.
for reason in ["cancelled_before_submit", "skydive_not_foreground", "skydive_working", "skydive_voice_active"] {
  focus = .other
  precondition(check { blocked = reason; focus = .confirmed } == reason)
  blocked = nil
}
focus = .other
precondition(check { draft = "user draft"; focus = .confirmed } == "existing_draft")
draft = nil
precondition(check() == "editor_value_unavailable")
draft = "prompt"
focus = .other
precondition(check("prompt") == "editor_focus_mismatch" && time == 0 && requests == 0)
focus = .confirmed
precondition(check("changed") == "draft_changed_not_submitted")
