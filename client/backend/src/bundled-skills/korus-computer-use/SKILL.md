---
name: korus-computer-use
description: Required procedure before using Korus Computer Use to interact with macOS apps.
---

# Computer Use

Use only {{mcpServerName}} tools. Native Computer Use/sky.* target another host. {{productName}} checks the helper and permissions before offering these tools. Go straight to the requested app. If access fails, stop and report the missing permission.

## First observation

For visual tasks (games, canvases, layout), start with a window screenshot. Skip the AX hierarchy until you need controls or text. With exec, run this whole example once, replacing Safari with the known app. No tool search or list-apps is needed.

```js
async function preview(name) {
  store("cuTarget", null)
  const list = await tools.mcp__{{mcpServerName}}__computer_use_list_windows({app: name})
  if (list.isError) return text(list.content)
  const {app, windows} = list.structuredContent
  if (!app?.pid || windows.length !== 1 || windows[0].is_minimized) return text({app, windows})
  const target = {pid: app.pid, window_id: windows[0].window_id}
  const shot = await tools.mcp__{{mcpServerName}}__computer_use_screenshot(target)
  if (shot.isError) return text(shot.content)
  store("cuTarget", target)
  text({target, ...shot.structuredContent.coordinateSystem})
  image(shot.content.find(block => block.type === "image"))
}
await preview("Safari")
```

Verify the intended content before acting. Reuse `load("cuTarget")` only after success. If the list is ambiguous, select by the user's explicit target or ask. Never guess from focus or window order. Convert original image pixels to absolute points with `x = bounds.x + px / imageScaleFactor` and likewise for y.

## Targeting and actions

1. For canvas and game controls, post a single left click directly to the selected window without moving the real pointer. With absolute logical coordinates `x` and `y`, use `await tools.mcp__{{mcpServerName}}__computer_use_click({...load("cuTarget"), x, y, window_targeted: true})`. Never combine this with physical input, menu scope, an index or a selector. A result with `dispatchAttempted: true` and `verified: false` leaves the app’s response unconfirmed. Check a fresh screenshot after the first click or key. On `input_delivery_uncertain`, inspect the window before any retry to avoid repeating an action that already took effect. Never retry automatically with physical input.
2. Target the known app or discover/launch it. computer-use-list-windows → explicit window_id for state, screenshot, focus and actions. Refresh after window changes; never silently switch targets.
3. For semantic tasks, start with computer-use-get-app-state: full hierarchy first, per-window diffs later; stable element_index. Lost baseline: disableDiff=true. Keep traversal settings consistent; "=" lines are unchanged ancestors.
4. Use AX for accessible controls. AX reads and clicks work in the background without focus-app. Physical clicks, right/middle clicks and drags move the real pointer and require foreground. Never use them for pointer-free tasks. Keyboard input targets the selected window without activation.
5. type-text with element_index verifies editable focus and focuses the control itself; replace/submit are explicit. Untargeted typing requires confirmed focus, and AX [focused] markers do not prove where keys go (a background Safari page can report its field focused while keys reach the address bar): after element_focus_failed use set-value, never untargeted typing. Use paste only for formatted Markdown/HTML, which apps usually accept only in the foreground.
6. Forms: fill-form takes fields in order (element_index plus one of text, checked for a checkbox/radio, option for a dropdown, value for a slider) and stops at the first failure. To see a dropdown's choices, read just that dropdown (get-app-state rootElementIndex): its line lists options=A|B|C; a wrong option returns the available choices. Never click a dropdown: it opens its menu over the user's screen.
7. accessibilityScope="menu_bar" reads need no window ID/screenshot; actions require window_id. Select AXMenuBarItem semantically; computer-use-dismiss before content/typing. No hover/mouse-move.
8. Batch deterministic actions; observe={} returns settled state, waitForText waits for a result. Check actionResult, settling.timedOut and UI before proceeding. Failed observation does not justify replaying non-idempotent input.
   In exec, await known actions in order (`tools.mcp__{{mcpServerName}}__computer_use_click`, `…_press_key`, `…_type_text`) and finish with one observation. Stop at the first failure and return it. Check visual changes with `…_screenshot`; for AX use `…_get_app_state` and print `text(result.structuredContent.text)`.
9. Observations default to text; includeScreenshot=true adds visuals. Coordinates are absolute macOS logical points, not preview pixels. rootElementIndex narrows AX; retain labels/values/controls, not matching text alone. Selectors target only the matched element; the helper does not infer task groups. Pass label (the control's visible name, e.g. "First Name") on element actions and fill-form fields: the user sees it instead of the element number.
10. File open/save dialogs are sheets of their window: keep the same window_id. Press Super+Shift+g to open Go To, then type the full path into the Go To field with type-text (replace: true, submit: true). Verify the selected filename and the enabled Open/Upload button, then press Return to confirm.
11. computer-use-stop when finished. Otherwise every call resets the 30-second idle timeout.
