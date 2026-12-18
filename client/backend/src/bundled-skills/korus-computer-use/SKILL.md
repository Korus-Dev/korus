---
name: korus-computer-use
description: Required procedure before using Korus Computer Use to interact with macOS apps.
---

# Computer Use

Use only {{mcpServerName}} tools. Native Computer Use/sky.* control another host. Permissions are prechecked. Stop and report missing access if denied.

**Batch every predictable step in one exec, including startup.** Before ending an exec, ask what decision needs the model. If the next step is known or a check in code can determine it safely, keep going. Stop for judgment, approval or a failed safety check.

## Start once

Call `tools.mcp__{{mcpServerName}}__computer_use_start({app})` once with an exact name or bundleIdentifier. Add `launchIfNeeded:true` only when asked to open the app. Skip discovery and status checks.

Verify startup succeeded, the UI settled and the target matches the observed PID and window ID. Save the target with `store("cuTarget", target)` and continue in the same exec when safe.

If `shortcutSkipped` is true or the target is null, inspect the returned choices before proceeding. Never repeat an uncertain action or send keys to bypass a failed focus check.

Read structuredContent.text for controls, forms, files and navigation. Skip screenshots unless AX lacks necessary information. Only for pixel tasks (canvases, games, layout), use this screenshot-only variant with the requested app:

```js
const r = await tools.mcp__{{mcpServerName}}__computer_use_start({app:"Preview", visual:true})
store("cuTarget", r.structuredContent?.target ?? null)
text(r.structuredContent ?? r.content)
const shot = r.content.find(b => b.type === "image")
if (shot) image(shot)
```

Verify the content. Reuse `load("cuTarget")` ({pid, window_id}) only on success. Without target, resolve the returned choices by explicit user intent or ask. Never guess from focus or order. After window changes refresh with computer-use-list-windows by PID and bind the intended window explicitly. File dialogs are sheets of the same window.

## Batch across UI changes

Await each action in order. Prefer advertised shortcuts when faster. Use `observe:{}` on the last action before a check and at the end. Check changed UI inside the same exec and continue with fresh targets.

For example, open a field, verify focus, enter text, verify the value and selection, then submit if authorized. Keep all of that in one exec when those checks can be made in code.

For two known controls that stay valid together, use their latest indexes.

```js
const target = load("cuTarget")
const click = tools.mcp__{{mcpServerName}}__computer_use_click
const first = await click({...target, element_index:42})
if (first.isError) text(first.content)
else {
  const last = await click({...target, element_index:48, observe:{}})
  text(last.structuredContent ?? last.content)
}
```

## Check before continuing

- Use `waitForText` only for text expected on the next screen.
- Check each result. Stop on error, `settling.timedOut`, ambiguity or uncertain delivery. Never replay input. Pause before consequential actions and verify focus, value and selection before submitting.
- For `perform_secondary_action`, use the exact action and element index advertised together in the latest observation. On `input_delivery_uncertain`, inspect the attached observation without repeating the action.
- AX reads and clicks work without focus-app. Use the latest window's indexes. Supply label for activity titles. Selectors match one element. get_app_state returns per-window diffs ("=" unchanged ancestors), disableDiff:true restores a full baseline. Keep traversal settings consistent. rootElementIndex narrows a read.
- Indexed typing verifies editable focus. Untargeted typing requires confirmed focus. An AX [focused] marker alone is insufficient. After element_focus_failed use set_value, never untargeted typing. Reserve paste for formatted Markdown/HTML, usually foreground only.
- fill_form takes ordered fields with element_index, label and one of text, checked, option or value. Read a dropdown with rootElementIndex for options=A|B|C. Never click a dropdown. Menu reads use accessibilityScope:"menu_bar" without window_id or screenshot. Menu actions require window_id. Select AXMenuBarItem semantically and dismiss before typing or returning to content. No hover/mouse-move.

## Visual input

Convert original image pixels using coordinateSystem: x = bounds.x + px / imageScaleFactor, likewise y. Use `await tools.mcp__{{mcpServerName}}__computer_use_click({...load("cuTarget"),x,y,window_targeted:true})` for one left click on a canvas. Never combine with physical input, menu scope, an index or selector. dispatchAttempted:true with verified:false leaves the effect unconfirmed. Check a fresh screenshot after the first click or key. Never switch silently to physical input. Physical clicks, right/middle clicks and drags move the real pointer and require foreground. Never use them for pointer-free tasks. Keyboard input targets the selected window without activation.
