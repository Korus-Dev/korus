---
name: korus-skydive
description: Delegate one short task to Skydive on this Mac when the user explicitly asks for Skydive.
---

# Skydive

Use `skydive-run` only when the user explicitly asks Skydive to perform the current task by name or through `@skydive`. A generic desktop request, a question about Skydive or an unavailable Computer Use tool does not authorize a handoff.

Delegate one low-risk task. It uses the visible desktop and Skydive allowance. Tell the user to leave the keyboard and mouse free. The app name guides Skydive but does not isolate the desktop. Keep secrets, payments, sending, publishing, deletion, permission changes and shell commands out of scope.

- Choose the already open target by macOS `app_bundle_id`. Give `task` a concrete goal and stopping point. Korus checks readiness and launches Skydive if needed.
- Prefer a distinctive `expected_text` that should newly appear in that window. The default deadline is 30 seconds. Set `timeout_seconds` from 5 to 45 if needed.
- Example: `{"app_bundle_id":"com.apple.calculator","task":"Multiply 37 by 17 and leave the result displayed.","expected_text":"629"}`.
- Never drive the desktop concurrently or silently switch to another automation tool. Leave an existing draft, active task or voice session alone.
- Report what was observed. Only `verified: true` confirms that the expected text appeared. Submission, an idle window or an expired deadline alone cannot establish success. If interrupted or uncertain, ask the user to inspect Skydive and press Stop if needed. Never retry automatically.
