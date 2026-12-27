# MCP Servers

Korus runs local MCP endpoints inside `daemon` for agent collaboration and for
credentialed access to provider-hosted MCP servers. They are app surfaces, not
Codex-specific: every provider gets the same endpoints through session-local
configuration, and each driver translates only that into its native launch
contract. Tool schemas and descriptions are the reference for individual tools
(`client/backend/src/mcp/`); this document records the model around them. To add a tool,
read [custom-tools.md](custom-tools.md).

## Boundary

- `daemon` owns the server, collaboration state and tool effects. Electron main
  never starts it; it only receives app-owned backend events or client requests
  for desktop effects. The renderer never calls MCP.
- Only advertise tools backed by real Korus product capabilities, and never
  filesystem, worktree or process-control tools the product does not own.
- Debug desktop runtimes opt into backend restart tooling. Agents must obtain
  explicit authorization in the conversation before invoking it, including when
  the user connects remotely or from mobile. No desktop confirmation is shown.
  Electron rejects packaged, remote-host and shared-session callers. The result
  acknowledges scheduling because restarting can interrupt the calling tool.
- Streamable HTTP on loopback, ephemeral port, JSON responses, started before
  provider drivers so sessions receive a valid URL. `POST /mcp` only: the server is
  stateless per HTTP request while a process-local coordinator owns collaboration
  state, so `GET`/`DELETE /mcp` are rejected.
- Structured tool results include compact JSON in a text block for clients
  that omit `structuredContent` when forwarding results to the model. Tools
  with dedicated text or media content can supply their own representation.
- The app server is `korus`. When the harness supports server-wide preloading,
  the same registry exposes two disjoint catalogs. `korus` loads skills lookup,
  turn completion, active workflow tools and tools selected by explicit plugin
  or teammate mentions. `korus-extra` holds the remaining eligible tools. Each
  prompt selects its catalogs independently. Loading never grants permission.
  Scoped reviews have a single restricted catalog. Hosted servers keep their
  own approval policies. Presentation also recognizes the historical
  `workspace` namespace.

## Diagram icons

`fetch_tech_icon` has a stable catalog entry in regular agent sessions and can fetch
without an open Visualize pane. The daemon resolves exact marks from the
stack-diagram source chain and returns bounded base64 payloads, MIME types and
source/contrast metadata, including available dark variants. It keeps no disk
cache, in-memory result cache, asset registry or app-owned asset IDs.

Polished Diff Viz receives a private per-invocation endpoint exposing only this
tool, using an unguessable loopback capability URL and closing in the generation's
`finally` path. Its MCP configuration is per invocation, independent of
workspace-tool permissions; it does not disable unrelated provider-configured tools.

Image bytes are embedded directly in the generated diagram. Diff Viz components
carry their image payload; Visualize image elements carry it in `customData.iconImage`.
The renderer sanitizes SVG and converts embedded images into the saved canvas's
own PNG files, preserving source colors and offline/restart loading. Publishing
and editing use the pane's normal authorization.

## Enablement And Identity

Backends receive the server through request- or session-local configuration, never
by mutating user-global tool config.

- The caller is identified by `?agentId=<id>` in the agent-scoped URL. Tools infer
  it; models never pass their own agent ID or `from`. The same ID is injected into
  developer instructions and returned by `list-agents`.
- **Codex:** `thread/start|resume` config sets `mcp_servers.korus.url` and
  `default_tools_approval_mode = "approve"`, scoped to Korus tools; the rest of the
  session keeps normal approvals.
- **Claude:** the Agent SDK gets the same URL in `mcpServers`. Korus approves
  `mcp__korus__*` in its `canUseTool` callback rather than the SDK's `allowedTools`
  option, which would bypass the callback for other tools. Hosted servers keep
  their normal permission flow.
- **Antigravity:** the daemon selects native `allow_once` for MCP calls whose
  metadata identifies the session-supplied Korus server. Questions, built-in tools
  and other servers keep native approvals; tool titles never establish trust.
- **Cursor:** session-supplied stdio bridges capture each agent-scoped URL for
  app and hosted servers. Native permission callbacks require once-only app
  decisions; scoped identity does not grant approval-free execution or modify
  the user's native trust configuration.
- `daemon` appends developer instructions with the agent's ID, name and folder and
  the workflows models do not reliably infer from schemas. They distinguish
  engine-native subagents (inside the provider session) from Korus co-agents
  (`create-agent`); ambiguous requests to delegate require a clarifying question.
- App-owned procedures are bundled Markdown skills, loaded on demand through
  `read-skill`. Its response carries the full procedure in both text content and
  `structuredContent.markdown`, so clients that prefer structured results still
  deliver the instructions. Eligible plugins contribute names and descriptions
  to the agent's instructions. The reader resolves those plugins again on each
  request, including feature enablement, active review context and Mission stage.
  It cannot read personal skills or arbitrary files. Loading a skill grants no
  permission to perform its actions. The daemon bundles the same Markdown on
  desktop and remote hosts, independent of provider filesystem permissions.
- Codex approval of an MCP tool call arrives as `mcpServer/elicitation/request`.
  Korus never auto-accepts it: it becomes a `confirm_tool` request, resolved by the
  user (`allow`, `allow_conversation` and `always_allow` map to `accept` with
  `_meta.persist` of none, `session`, `always`; `deny` to `decline`).

## Custom skins

`set-skin` changes presentation through the connected desktop's normal client
preferences path. It does not alter daemon policies or another client's palette.
`korus-skin` supplies the authoring format and rendering constraints through
`read-skill`. A named definition is saved as an editable JSON file under the
app home's `skins` directory, which the Appearance skin picker lists as local
skins. Calling the same name without a definition
rereads that source, including when already active; disabling clears only the
active skin and retains the source and the user's palette/mode preferences.

## Collaboration Model

- Visibility is team-scoped (agents without a team see other no-team agents).
  Ambiguous names return a plain-text error directing the caller to
  `list-agents`. Use the recipient's folder to find its ID in the roster
  and pass that ID to `send-message`.
- Messages are delivered as normal backend prompts, not as a "check your inbox"
  instruction. An idle recipient starts a turn; a busy recipient is steered when the
  provider supports it, otherwise the message waits in the visible prompt queue
  (owned by `daemon`) and all pending messages drain into one delivery after the
  turn. `check-messages` is manual recovery only.
- The delivery prompt carries a versioned, JSON-encoded envelope between stable
  marker lines (`<<<APP_AGENT_MESSAGES_V1>>>`). The renderer parses only the
  envelope, so delivery guidance can change without breaking sender labels; it also
  still recognizes the earlier prose envelope in hydrated history.
- Inbox and connection state is process-local and bounded. Durable collaboration
  history, if ever added, is app state and never a copy of provider transcripts.

### Flags and completion

- `finish_turn` is the last tool action of a substantive turn. On successful
  completion it may replace the thread flag. Omission preserves the current flag.
  `work_proposed` offers concrete separate work identified in discussion without granting execution
  authority; it cannot replace implementation already requested in the conversation.
  Proposals require a fresh Git identity with the current branch equal to the repository’s
  default branch. Non-default branches, detached checkouts and unavailable Git identities
  discard the requested flag. Workflow-managed agents retain their own proposal lifecycle.
- Proposal responses use the agent-scoped flag service for current-conversation
  implementation, delegation, Mission creation and dismissal. Implementation
  submits to the source conversation using its current agent and workspace;
  delegation and Mission creation use their existing procedures and authority boundaries.
  One in-flight response covers each proposal. Acceptance clears the
  proposal; submission failure preserves it for retry. Every new provider turn clears
  all thread flags and prompt suggestions, including queued and internal starts.
  Prompt admission, including queue admission, clears them; rejected submissions
  preserve them. The submitting client hides flags immediately while admission is
  pending and restores them on rejection unless a newer flag has arrived.
  Stale snapshots and admission responses cannot restore a submitted flag while
  the client waits for its authoritative clear; a fresh flag publication remains visible.
  Successful steering clears them.
  Duplicate starts cannot erase hints published by the current turn. Handoffs assess
  review readiness unless review is deferred or the user requests immediate commit/push.
  Flags are persisted app state cleared with the conversation runtime.
- Prompt suggestions are agent-scoped Korus metadata, not provider conversation
  state or draft text. The renderer uses the SDK's placeholder contract; a
  suggestion never authorizes or submits work. Suggestions reuse the active
  model's finish-turn call rather than invoking a separate model.

### Delegation

- Host discovery is an on-demand query rather than cached tool-description state.
  Repository paths and worktrees belong to the selected host. Cross-host workers
  retain the caller's team and collaborate through its controlling daemon; that
  daemon owns durable task records and validates remote callback identity. Native
  execution and filesystem tools remain on the worker's host.
- `create-agent` expands a targets array into independent co-agent creations in
  the caller’s team; a single creation uses one target. Shared defaults are merged
  with per-target overrides, with execution defaults reset on provider changes.
  Results retain target order and preserve successes when another target fails.
  Failed startup returns the allocated worker identity when one exists, so
  callers can recover it without duplicating the worker.
  A target without `repoPath` creates a Quick Chat in the caller’s team, as the
  UI does, with its prompt, name and selection; it cannot take a worktree, host,
  destination or durable task. The caller is recorded as its delegating agent so
  it can close it like any co-agent.
  The scalar request/response remains a compatibility boundary for existing
  callers and remote provisioning; both forms use the same creation pipeline.
  An optional initial feature label is saved with the team roster without
  replacing a saved user label or renaming Git branches.
  Creation leaves client sidebar organization unchanged and creates each worker
  without selecting it,
  optionally with an isolated worktree, and stays pending until the new agent
  accepts its initial prompt. `prompt` is the concise visible request;
  `instructions` supplements canonical task references with missing context,
  decisions and delivery constraints, prepended inside an escaped `<context>`
  block (presentation separation, not secret storage: both stay in the transcript).
  Model, effort and service tier inherit from the caller only for the same backend (each can be
  overridden; antigravity has no service tier); another backend uses its own defaults. A service tier
  can be given as its catalog ID or an unambiguous speed label on the selected model.
  Target-provider saved approval settings apply before the initial prompt. Explicit or inherited model selections override
  model defaults without replacing that approval policy.
- `close-agent` lets creators close their co-agents while they are working,
  waiting for input, idle, or in error. Closing interrupts the active turn and
  clears queued prompts and requests. Worktrees and branches are preserved.
  In-flight prompt submissions and handoffs must settle before closure, and
  unfinished durable tasks must be completed or cancelled.
- With a `task` contract (`title`, `doneWhen`), a stable parent-scoped `requestId`
  is mandatory and reused after a timeout. Returned `taskId`/`agentId`/status
  describe accepted startup, not completed work.
- Plan and Goal delegation require an explicit user request and are mutually
  exclusive. Plan delegation submits the first prompt in provider Plan mode;
  the existing interactive plan review owns approval before implementation.
  Durable assignments waiting for that approval remain needs-input, without a
  completed result. Regular startup explicitly uses default mode, including when
  its native conversation inherits a planning parent's settings.
- Goal delegation uses the same app-owned goal operation as the composer, with
  the assignment and its context as the objective. Durable tasks persist that
  startup choice and keep their result-reporting contract; retries do not start
  a second goal. Unsupported providers are rejected before provisioning.
- `complete-task` (worker, before `finish_turn`) saves a provisional result that
  finalizes only after that exact turn succeeds. `wait-tasks` (`any|all`, 0–30 s)
  ends on completion, failure, cancellation, interruption or needs-input; a timeout
  leaves work running. `cancel-task` interrupts only the recorded execution.
  Unrelated agents cannot read, complete or cancel another's tasks. Guarantees and
  retention are in [architecture.md](architecture.md#durable-delegated-tasks).
- `create-project` exists only for Quick Chats and reuses the New Project service;
  a later failure leaves the created folder or agent for recovery.
- `get-diff-stats` is read-only and offered to agents with a working folder. `scope` picks
  `uncommitted` (default), `unstaged`, `staged`, `branch` (optional `baseRef`) or `commit`
  (needs `sha`) or `lastTurn` (the agent's most recent recorded turn diff); it returns lines added and removed and files changed, in total and per file
  type (code, test, docs, other), using the same classifier as the review pane.
- `create-mission` lets an agent on a local team start a Mission when the user asks
  (`/mission [instructions]` expands into that request). It creates the Mission with
  the caller as orchestrator, waits for the first stage's lead agent to exist, sends
  the supplied brief to that lead as its first message and asks the renderer, through
  `mission.focusRequested`, to open the Mission. Optional `backend`, `model`,
  `reasoningEffort` and `serviceTier` set the lead's provider and model; the model, effort
  and tier are checked against the provider's catalog before the Mission exists, and later
  stages follow the lead. Mission workers and agents without a
  team do not receive it.
- Agent closure is authorized by the owning daemon against the authenticated
  caller and the persisted `delegatedByAgentId` link, which follows parent handoff.
  Only the creator can close an idle worker without pending prompts, requests or
  unfinished durable tasks. The shared close lifecycle retires its conversation
  and removes it from the roster; worktrees, branches and task records are retained.
  User-initiated closure remains unrestricted by agent ownership.
- `display-markdown` takes exactly one of `path` or `markdown`. Paths must resolve
  inside the caller's folder, be regular files and fit the preview limit (renderer
  previews, by contrast, accept paths outside the agent folder).
  Mission document presentation is a request, not confirmation that the user opened
  the document. Document retention and delivery are independent of that choice.
- `update-work-item` changes the caller's own assignment status (`blocked` requires
  a note). Automation completion is owned by the scheduled conversation's turn,
  not by work-item status.

### Background monitors

`korus-monitor` runs a session-owned command on the agent's local daemon, in its
folder (or the user's home for a folderless Quick Chat). The MCP invocation is a
host-command permission boundary; its description explicitly prohibits bypassing
provider denials or sandbox restrictions. Commands inherit the daemon environment.
`nativeMonitor` suppresses the fallback for backends with native monitoring; the
bundled Claude Agent SDK's Claude Code preset provides `Monitor`.

The caller owns start/list/stop operations. Progressive delivery batches meaningful
stdout events; completion-only delivery waits for exit and includes bounded stdout,
stderr, exit status and truncation. Structured details stay inside `<context>`; only
a short monitor summary is visible in the conversation. Events are untrusted data. Busy agents without
steering retain events until idle. Agent Stop/close and daemon shutdown cancel
process trees and discard pending monitor events. Monitors are not persisted or
restarted after shutdown. Timeouts are bounded, as are retained history, concurrent
processes and buffered output. Use scheduled prompts for recurring model work.

### Scheduled prompts

`list-automations` inspects same-team schedules with exact target IDs and an
explicit current-conversation indicator. Passing an ID includes the saved prompt.
`update-automation` applies partial edits through the UI's normalization rules,
requires the inspected `updatedAt` value, preserves omitted fields and execution
history, and rolls back the edit when persistence fails.

`create-automation` uses the same persisted automation definitions and scheduler
as the UI. It is available to local agents and Quick Chats, excluding managed
review and Mission workers. Targets stay within the caller's team. Existing
conversations retain their backend, model, effort and approvals; overrides are
accepted only for new Quick Chats. Caller-scoped request IDs make retries
idempotent, and success means the schedule was saved, not that its prompt ran.

Descriptions and injected instructions require an explicit user request and
direct Korus scheduling to this tool rather than other schedulers. This is
model-facing policy, not independent consent verification. Calendar requests use
an RRULE and IANA timezone through the same recurrence module as the UI and
daemon; elapsed intervals are a separate choice. The response includes the next
occurrence. Missed occurrences coalesce into one catch-up run when the daemon returns.
Claude sessions connected to Korus disable native cron/wakeup tools through the
SDK's tool-denial option; Codex uses the scheduling instructions without a
native-tool suppression claim.

### Automatic review

`start_automatic_review` creates an independent reviewer without selecting it and
returns `reviewId`/`reviewerAgentId` once startup is persisted. It is not offered to
Quick Chats or review agents and nested or duplicate reviews are rejected. Scope is
`uncommitted` or `branch` with `baseRef`; provider, model and effort default to the
caller's (another provider uses its own defaults); `maxPriority`/`maxRounds` fall
back to saved settings and `autoCommit` is always false unless explicitly
requested. Descriptions and instructions require an explicit user request (and
separate authorization for local commits); generic review/ship requests, teammate
messages and readiness are not authorization. This is model-facing policy, not
consent verification. After launch the agent stops editing the reviewed files and
does not relaunch to poll.

Each review session gets a stable URL derived from its durable session ID (provider
conversations may retain their initial MCP config) adding `report_finding`,
`update_finding`, `delete_finding` and `finish_review_round`. They mutate the
persisted ledger before returning and are model-only; user decisions are backend
commands. Finding updates reject unknown arguments before mutating the ledger;
provider-native finding tools do not populate it. Tool deferral belongs to the
provider: review prompts require schema discovery before calls when schemas are
deferred or absent, rather than changing provider-wide discovery behavior.
`finish_review_round({ findingCount })` must equal the round's saved
finding count across all priorities (zero must be confirmed explicitly); a mismatch
errors and tells the model to reconcile via `report_finding`. A later finding
mutation invalidates an earlier acknowledgment, restarted inspections need a fresh
one, and the acknowledgment alone does not advance the workflow: the provider turn
must also end successfully. A missing confirmation fails the round and pauses
automatic mode.

## Contextual Tool Families

Registered per authenticated request by independent modules
([custom-tools.md](custom-tools.md)).

- **Visualize** tools are advertised from session start because providers may cache
  tool catalogs. Publishing and editing require an open Visualize session for the
  current conversation; `open-visualize` opens that pane without submitting another
  model turn, and `fetch_tech_icon` can run without an open pane. Model guidance
  keeps small diagrams in chat through Korus's `excalidraw` custom fenced-block
  renderer and directs larger or editable diagrams to the pane. The SDK owns the
  generic custom-block extension; Korus owns Excalidraw validation and rendering.
  Mermaid is limited to the families `beautiful-mermaid`
  renders (flowchart, state, sequence, class, ER, XY); other types use SVG, and
  unsupported Mermaid is rejected before it reaches durable state. Generated-image
  inputs must resolve inside the generated-images root (10 MiB cap); snapshots keep
  only the relative path, MIME type and alt text. Source-diagram replacement is
  last-write-wins; **editable canvases require an expected revision** (a stale
  revision is reread, never blindly retried), validate a bounded edit batch against
  stable IDs before applying, and serialize writes per visualization across agents.
  Whole replacement is rejected once a canvas exists. The view tool reports
  unavailable while a changed scene has no fresh preview.
- **Mission** tools register for authenticated Mission workers by their recorded
  assignments, not current turn or run status, so failed or finished attempts can
  still read artifacts; ordinary agents never receive them. Availability permits
  inspection; backend ownership checks separately control mutations and reject
  stale or superseded attempts. Finding-reporting tools are discoverable from the
  first Mission assignment so reused provider conversations retain them across
  stages; reporting still requires ownership of the active Review run, and
  remediation updates require the assigned finding. A failed attempt stays
  recoverable: its worker can continue and submit later, and success clears the
  error. Mission and run IDs are
  inferred from identity, never model input. Implementation workers read their
  explicit ticket assignment through `get-mission-assignment` and submit evidence
  against its stable ticket ID; the daemon owns backlog updates and aggregation.
  The lead alone can reopen earlier reached stages; repository workers cannot change
  the lifecycle. Ticket upserts preserve the backlog and completion for unchanged
  work; content revisions reset only the edited ticket. An expected artifact revision
  rejects stale edits, and identical creations reuse the existing ticket.
  Existing full-artifact submissions remain compatible, with assignment errors
  identifying the expected ticket and recovery call. Other stages still submit
  complete artifacts. Mission workers get no generic
  thread-flag tools. Behavior is in
  [architecture.md](architecture.md#missions).
- **Browser:** `browser-open` opens the agent's Browser workspace without changing
  selection and waits for load; other `browser-*` tools operate the sandboxed page
  through `client/browser/open|execute`. Hidden panes retain their agent's guest.
  Background clicks use DOM activation without a trusted user gesture. A targeted
  DOM read can verify the live value of a single eligible field. The renderer
  never exposes DOM, cookies or screenshots to page scripts.
  `browser-list-tools` discovers top-level WebMCP tools on HTTPS and loopback pages.
  Initial discovery allows late registration after page load. The browser transport
  gives discovery 15 seconds and reserves the longer approval deadline for calls.
  `browser-call-tool` accepts a registration ID and input. The UI SDK binds IDs
  to the guest document. Korus checks shared settings for an exact origin or
  all-sites grant on every call, including read-only tools. Grants apply across
  agents and workspaces until revoked. Only the requesting window can answer a
  pending prompt. Denial applies to one request. Page metadata
  and results are untrusted. Navigation or replacement invalidates pending calls.
  Viewport changes reuse the renderer's device controls; the desktop waits for
  the targeted pane to acknowledge layout before reading the guest's actual CSS
  dimensions. Hidden/closed panes cannot report a successful resize. Device presets
  change viewport size only, not user agent, touch input or pixel density.

## Image generation

Non-Codex agents can request raster images through an internal Codex Luna
conversation on the owning daemon. Codex must be enabled and connected. The job
uses the existing SDK conversation operations without creating a Korus teammate
or changing the caller's conversation or model settings. Only media attached to
completed image-generation items is returned; assistant-authored image links
are not generation results.

The tool points agents to the bundled `korus-imagegen` procedure for generation,
asset placement and inline image responses. Its result includes Markdown image
syntax with the actual saved path, so the requesting agent can embed its selected
output in the answer rather than only reading the image or reporting a filename.

The composer offers this procedure as `$imagegen` to eligible non-Codex agents,
alongside their native skills. Its `korus:skill/` catalog path identifies a bundled
MCP procedure, not a filesystem skill. An existing native `imagegen` keeps its name;
Codex retains its native image-generation skill.

The daemon saves images with unique filenames under the app-owned Codex home's
generated-images folder and returns image content with those paths. Provider file
results must resolve inside that folder. Project assets are copied into the
workspace by the requesting agent. Cancellation interrupts the internal turn,
and completion or failure deletes its conversation.

## Mobile Simulators

The provider-independent simulator tool routes authenticated caller identity through
`client/mobileSimulator/execute` to Electron's local device service. The pane uses
the same service through typed preload IPC. It is unavailable on web hosts and to
remote agents. Attaching, from the pane or through the tool, needs no prompt: the simulators are local
to the user's own machine. Either grants one agent an exclusive attachment;
input and observations require its opaque attachment ID. Detach, shutdown, agent removal,
backend disconnect and desktop shutdown revoke that authority. `shutdown` powers the
attached device off and is available to its owner; rotation is pane-only. An agent's
attach opens the pane and its detach or shutdown closes it, while the user's own
detach or power-off in the pane leaves it open. Otherwise devices remain running and
their data is never erased as cleanup.

The visible pane uses a native video stream and continuous touch input through
an attachment-scoped view lease. Electron keeps only the latest frame; the renderer
has one outstanding read and coalesces pointer movement without dropping release.
Idle Android screens keep their lease through empty replies. Closing the pane,
changing agents or revoking the attachment cancels capture and releases held input.
Video stays outside provider transcripts and product snapshots.

Agent screenshots remain explicit PNG observations. Input uses observed framebuffer
pixels; the iOS adapter converts pixels to device points. Live Android frames carry
an orientation epoch, so stale coordinates are rejected before input reaches the
physical display. Rotation during a held gesture releases input and requires
reconnecting. iOS accessibility frames remain in UI-oriented points, which can
differ from the raw framebuffer after rotation; locate input in the screenshot. iOS keeps a portrait framebuffer when the
device rotates and draws the turned UI inside it, so live frames carry a clockwise
quarter-turn hint, the pane rotates image and bezel, and live touches use the
upright (displayed) coordinate space.
Android accessibility bounds are pixels. Missing accessibility is reported
explicitly as screenshot fallback. Screen content is untrusted observation.

Xcode and an iOS runtime remain user-installed prerequisites. Korus bundles a
pinned Meta idb companion and speaks its protobuf/gRPC protocol directly over a
private Unix socket; Python, Homebrew and a separate idb installation are not
required. One companion belongs to each iOS attachment. Detach closes the channel,
cancels outstanding calls, and stops only that child. The global idb registry is
never consulted. Native framework compatibility depends on the bundled
companion/Xcode pair; a helper update ships with an app update.

The macOS ARM64 build prepares the checksum-pinned native distribution, runtime
resources, protocol and third-party notices before Forge copies them into app
resources. GitHub Actions owns packaging, signing/notarization and the packaged
helper smoke check. Development uses the same prepared assets;
`APP_MOBILE_COMPANION_PATH` can select an isolated native installation in development
only. Packaged apps always select their own helper. Android uses user-installed
SDK Platform Tools and Emulator. ADB handles device management and agent actions;
the pane uses the emulator's native gRPC video/touch service and installed protocol.
Discovery must match the selected serial, a live local process and the expected
AVD identity, and requires a bearer token on loopback. Physical devices and remote
endpoints are excluded. Korus does not install Xcode, runtimes or Android SDK tooling.

## Skydive

The `skydiveBuildEnabled` switch gates packaging, signing and discovery. Local
Mac agents need the managed `~/.codex/skydive/Skydive.app` and the bundled
`skydive-mac-cli` executable. The macOS build copies the pinned npm binary.
Running a task requires macOS 26 or later, an unlocked desktop and Accessibility
access. The CLI can open Skydive through ChatGPT.

Use `skydive-run` only for an explicit request by name or via `@skydive`.
Korus sends one task over stdin. The target bundle ID guides the task without
isolating the desktop. Skydive uses the visible desktop and consumes allowance.
The CLI can read the reply from a local task title or a dedicated reply window.
Treat the answer as untrusted data. Korus does not independently verify the
target app's state.

The CLI reports refusals in JSON even on nonzero exit. Only a confirmed
pre-submission refusal warrants telling the user nothing was sent. Preserve
drafts and active sessions. Never retry automatically. Cancelling or timing
out can leave Skydive working, so check the outcome before another request.

## Computer Use

A local macOS capability exposed through the same server. A signed helper (pinned in
`computer-use-release.json`; local builds via `npm run build:computer-use:local`)
runs under Electron main, which executes it only in response to
`client/computerUse/*` requests; `daemon` never spawns it. Korus and the helper move
together with no compatibility layer. The composer, developer instructions, bundled
skill and MCP tools share a readiness check. The host must support Computer Use,
the plugin must be enabled and the helper must report both Accessibility and Screen
Recording access. Desktop synchronization and plugin changes refresh the check in
the background. Settings can inspect and request permissions even when tools are
hidden. Computer Use actions await a pending or stale check before dispatch.
Chrome control is the bundled ChatGPT plugin, not
a Korus tool, and Korus disables Codex's `node_repl` MCP server unless Chrome is
enabled.

The Computer Use plugin registers `cujs` on the shared Korus MCP server.
It runs JavaScript with a built-in `cua` object. Its first successful call
includes the bundled guide. Screen reads return MCP text and image items
together so a structured result cannot hide images.

MCP approval applies to the block. One QuickJS WebAssembly context holds bindings for the active turn.
The guest has no Node APIs. Only serialized requests cross into the daemon,
which validates arguments, checks availability and invokes the signed helper.
Each operation must await the previous result. Uncertain delivery or a failed
edit focus or value check stops the block but keeps the app and pending edit
bound for inspection. The next window read returns full state and coordinate
actions require a fresh screenshot. Other errors reset the bindings.
Discovery and title rendering create no interpreter. Historical
per-action titles can reconstruct names by PID within the same agent and turn.

- `cua.getApp` accepts a display name, path or bundle ID. Process identifiers
  stay inside the adapter and helper. If an action loses its target, one
  read of the original window must confirm the same process and window to
  retain the binding. The adapter never repeats input or retargets by name.
  Launch requires explicit opt-in and leaves activation off. The desktop
  is eligible only when it is the sole window or explicitly selected.
  Electron checks the helper instance before dispatch. Restarting it invalidates
  both live bindings and window choices because native IDs can be reused.
  Ambiguous windows require explicit selection. A new-window shortcut follows
  only one new, non-minimized key window without sheets in the same process.
- Pending edits belong to a live window within one turn and helper session.
  Rebinding a handle or resetting the script preserves the original window's
  edit. Moving the caret invalidates the range but preserves the selected
  field. Keys that act on the selection require focus in that field.
  Typing, paste and text-field value changes require verification before
  further insertion, switching value targets, Tab traversal, a click, a
  Return chord or native confirmation. Native typing turns line breaks into
  Return keys, so multiline input uses paste.
  An indexed `setValue` can leave focus elsewhere. Both `confirmEdit` and
  the next click reread that field by index. Keyboard input, typing and
  paste still require matching focus.
  A full replacement can correct a mismatch. Formatted or corrected text
  can be verified against its full visible value.
- AX indices belong to the selected window's latest observation. Only the
  final observation reaches the caller. The helper shares AX history across
  owners. A diff must reference the last revision delivered to this caller
  for the same window and traversal scope. A missing or mismatched baseline
  requires a full read.
  Only reads can repeat. An uncertain dispatch can still change the UI.
  A follow-up observation preserves the error and never retries the action.
  An advertised secondary action with an ambiguous native result permits
  the script to observe the window before issuing further input.
  Native verification owns the outcome.
- Window screenshot pixels map to logical screen points using the captured
  bounds and scale. Coordinate clicks default to a single window-targeted
  left click. Physical input requires explicit opt-in and a foreground,
  unobstructed target. There is no automatic fallback.
- Requests bind to the live turn at arrival. A disconnected request stops
  queued commands even if the turn stays active. Completion, interruption or a
  terminal session error disposes the interpreter, cancels pending steps and
  releases that turn's helper ownership independently of `finish_turn`. Electron
  retains the shared process until the last owner releases it, with a 30-second
  idle timeout as a fallback. Settings probes acquire no turn ownership.

## Hosted MCP Gateway

Provider-hosted servers (GitHub, GitLab, Linear) are reached through a transparent reverse
proxy at `/mcp/providers/<provider>?agentId=…`, backed by a small catalog of public
transport facts (server ID, upstream URL, owning work integration). Connecting an
integration enables its eligible entry; sessions see local servers named `github`,
`gitlab`, and `linear` with the upstream tool names and schemas.

- `WorkIntegrationManager` is the credential authority. The gateway asks it for an
  authorization header on every upstream request, replaces any caller
  `Authorization`, and on upstream `401` rotates the credential and retries
  **once**. A refresh failure marks only that provider as needing reconnection.
- CLI connections supply app-owned operations through `gh` or `glab`, without
  bearer credentials. They do not enable hosted MCP or permit token extraction.
- GitLab MCP requires a direct OAuth token with the `mcp` scope. Connecting GitLab
  requests `api mcp` together; register both scopes on the Korus public OAuth
  application. The daemon verifies MCP initialize and tool discovery before
  publishing its local URL, and rechecks eligibility on hydration or Settings retry.
  GitLab can refuse MCP access for an account (HTTP 403); the server is then
  simply not offered to agents until a later check succeeds. Project permissions still apply to individual
  tools. See [GitLab's MCP prerequisites](https://docs.gitlab.com/user/model_context_protocol/mcp_server/).
- GitLab MCP eligibility is public metadata separate from API connection state.
  Missing scope, a refused MCP request, or an unavailable MCP endpoint does not disconnect
  native repository/backlog/MR access or another provider. A cached gateway URL
  checks eligibility again; HTTP permission denial disables only GitLab MCP.
  Permission upgrades retain native credentials and coordinate with their refresh.
  Denial, cancellation, expiry, and a different OAuth account preserve the original
  connection. Cancellation during credential storage restores the original token
  through the serialized token-store boundary. Only the daemon holds grant tokens;
  snapshots and harness configuration contain capability state and local URLs.
- Never configure a provider's remote URL or bearer token directly in Codex, Claude
  or user-global MCP settings: that exposes a rotating secret to the harness and
  prevents safe refresh. Tokens never appear in session config, URLs, tool I/O,
  renderer state or logs.
- Disconnecting disables the entry for future sessions; a running session keeps its
  local URL but calls fail until reconnect. Every request requires a known agent.
- Codex app-server is launched with the curated GitHub/Linear plugins disabled,
  process-locally, to avoid duplicate tool surfaces; the shared Codex config is
  untouched. The ChatGPT GitHub connector is disabled per thread only when that
  thread receives Korus's authenticated `github` proxy, so a missing integration
  leaves the connector as a fallback.

## Tests

Cover each layer a change touches: coordinator contracts (connection, visibility,
messaging, status, errors), Streamable HTTP round trips (listing and calls), gateway
behavior (header filtering, credential injection, session forwarding, one-time
refresh retry), and backend session tests proving the URL and developer instructions
are injected. Add coordinator tests first.
