---
name: korus-computer-use
description: Computer Use guide for interacting with macOS apps through cujs.
---

## Computer Use

Control native apps on the user’s computer by reading or operating UI. Prefer purpose-built connectors, APIs, or CLIs when available.

- Use `cujs` (JavaScript) for all UI actions.
- Do not use other technologies besides `cujs` for computer interactions, unless specifically requested by the user (e.g. AppleScript, `osascript`, JXA, System Events, CGEvent synthesis).
- Prefer a dedicated plugin or skill when it can complete the task; use Computer Use for interactions that are not exposed through a more specific interface.
- `cujs` state is persistent across calls in the same turn
- If you get an app, the initial UI state is automatically included in the tool result.

## API

```typescript
type Vec2 = [x: number, y: number];
type ObservationOptions = { emit?: boolean };
type StateOptions = ObservationOptions & { disableDiffing?: boolean };
type StateAndScreenshot = {
  state: string;
  screenshot?: Uint8Array;
};
type PasteOptions = { format?: "text" | "md" | "html" };
type ClickOptions = { physical?: false; mouseButton?: "left"; clickCount?: 1 | 2 | 3 };
type PhysicalClickOptions = { physical: true; mouseButton?: "left" | "right" | "middle"; clickCount?: 1 | 2 | 3 };
type SelectTextOptions = {
  prefix?: string;
  suffix?: string;
  selectionType?: SelectionType;
};
type Direction = "up" | "down" | "left" | "right";
type SelectionType = "text" | "cursor_before" | "cursor_after";

interface App {
  getAXState(options?: StateOptions): Promise<string>;
  getScreenshot(options?: ObservationOptions): Promise<Uint8Array>;
  getAXStateAndScreenshot(options?: StateOptions): Promise<StateAndScreenshot>;
  click(target: number, options?: ClickOptions | PhysicalClickOptions): Promise<void>;
  click(target: Vec2, options?: (ClickOptions & { clickCount?: 1 }) | PhysicalClickOptions): Promise<void>;
  drag(from: Vec2, to: Vec2, options: { physical: true }): Promise<void>;
  scroll(target: number, direction: Direction, pages?: number): Promise<void>;
  selectText(elementIndex: number, text: string, options?: SelectTextOptions): Promise<void>;
  setValue(elementIndex: number, value: string): Promise<void>;
  performSecondaryAction(elementIndex: number, action: string): Promise<void>;
  paste(text: string, options?: PasteOptions): Promise<void>;
  pressKey(key: string): Promise<void>;
  typeText(text: string, elementIndex?: number): Promise<void>;
  // After inspecting a formatted or corrected edit, verify its full visible value before submitting.
  confirmEdit(elementIndex: number, expectedValue: string): Promise<void>;
}

type AppInfo = {
  id: string;
  displayName?: string;
  isRunning: boolean;
};

type State = {
  apps: AppInfo[];
  browsers: [];
};

declare const cua: {
  getState(options?: ObservationOptions): Promise<State>;
  computer: { target: "mac" };

  // Pass an app name, path, or bundle ID on macOS.
  getApp(target: string): Promise<App>;
  listApps(options?: ObservationOptions): Promise<AppInfo[]>;
};
```

## Native apps

`cujs` provides `cua` inside the script. On macOS, use `cua.getApp("Example App")` with an app name, path, or bundle ID.

```javascript
let app = await cua.getApp("Example App");
```


## Workflow

After performing one or more UI actions, call `getAXState()` before deciding what to do next. This keeps you in the current UI state and forces you to re-derive fresh element indices from the latest accessibility text instead of reusing stale ones.
For token efficiency, when appropriate, the accessibility tree will be returned as a diff from the most previous accessibility tree, listing only the elements that were removed, added, or changed. Prefer this default diff output; pass `{ disableDiffing: true }` only when you need a fresh full accessibility tree. After a screenshot-only observation, request a full tree before relying on accessibility indexes again.


Minimize model and tool round trips while retaining fresh UI state:

- Batch deterministic actions and the resulting `getAXState()` into one call. You may interact with the UI and return the updated state in that same call, so this does not require a separate tool call.
- Calling `cua.getApp(...)` returns an app binding and automatically displays the latest AX state after it runs.
- If a standalone `getAXState()` reports no accessibility-tree change, do not immediately repeat it without an intervening action. Use `getScreenshot()`, `getAXStateAndScreenshot()`, or `{ disableDiffing: true }` only when you can identify missing context that representation should provide.
- Prefer a directly relevant result already visible in the current state over opening broader intermediate UI such as “Show All.”
- Once the requested result is visibly present, stop exploring and respond.
  Perform one or more actions, and then fetch the latest state:

```javascript
await app.click(42);
await app.setValue(42, "openai.com");
await app.getAXState();
```

## Output

Text and screenshots are displayed automatically.

## Notes

- By default, prefer element-index actions over coordinate actions for efficiency when an accessibility element is available. Follow explicit task-specific instructions that require a different documented interaction method, such as using screenshots and coordinate clicks instead of DOM or accessibility-tree interactions. For native apps that support coordinate input, use screenshots and coordinates when AX actions fail. You can also get a screenshot if you need visual context.
- macOS app `paste` uses the system pasteboard then restores the user's previous clipboard contents.
- Use `typeText()` for a single line. For multiline text, focus the intended field and use `paste()`. To submit, use a separate `pressKey("Return")` so the edit can be verified first.
- Native app `scroll` accepts a page count on macOS.
- `selectText()` selects matching text in an editable element. Use `prefix` and `suffix` to disambiguate repeated matches, and `selectionType` to choose whether to select the text itself or place the cursor before or after it.
- On macOS, `cua.getApp(...)` accepts an app's display name, full app path, or bundle identifier and launches the app in the background if `launchIfNeeded: true` is passed to `cujs`. If display-name resolution fails, retry with the app's bundle identifier from `cua.listApps()`.
- If the UI is not behaving as expected, try fetching the latest `getAXState()` to make sure you have the latest context.
- `performSecondaryAction()` is for invoking an accessibility action that an element exposes besides a normal click, such as expanding a disclosure row, showing a menu, incrementing a control, or cancelling something. It requires an action actually exposed for that element in the accessibility text. Do not guess action names.
- `pressKey()` presses a key or key combination, including modifier and navigation keys. It supports xdotool-style key syntax. Examples: `"a"`, `"Return"`, `"Tab"`, `"super+c"`, and `"Up"`.
- `getAXState()` and `getAXStateAndScreenshot()` automatically wait an appropriate amount of time before capturing new state. In order to complete the task as quickly as possible, don’t pause or delay (ex: `setTimeout(...)`) before getting UI state. Instead, rely on the internal wait.

Persist until the request is fully completed end-to-end. Attempting an action is not completion: verify that the returned UI state visibly shows the requested result. If an action leaves the state unchanged, produces no results, or only reaches an intermediate page, try another approach. Respond only after the requested page, information, or state is visibly present, or explain a concrete blocker you cannot resolve.
