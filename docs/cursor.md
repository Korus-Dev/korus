# Grok Build and Cursor integration

Shared requirements are in the [Provider Integration checklist](provider-integration.md).

The `cursor` provider detects `agent`, `cursor-agent`, then `grok` through shared runtime
discovery. The CLI owns its login and settings. Korus keeps the existing
`~/.cursor` setup path for session metadata. Separate setup choices are rejected before
setup mutation: the native updater has no destination override, and its install
path is tied to the child home. Saved private contexts retain their captured
home and credential reader for compatibility; startup never migrates or deletes
them or silently selects another account.

Native authentication is owned by the Cursor driver. Bounded version/status
checks suppress browser opening. The unified Grok Build CLI uses 2.x versions
and the cached ACP login. Legacy Cursor uses date-based versions from
`2026.10.08` and the native Cursor login. Both use the same provider ID,
workspace checks and saved conversation references. If a session is missing
from native history, select the original CLI and account to reopen it.
Authentication checks expose only authentication state, validated version and
display-safe account/team metadata; credentials and native diagnostics stay private.
Unified sessions do not use legacy Cursor quota or billing credentials.
For legacy Cursor, the usage adapter reads the native login in place (macOS Keychain, or the native
credential file on other platforms), retaining its access token only in memory.
It queries fixed Cursor DashboardService read endpoints without redirects or
credential refresh, and returns only validated plan, quota and balance fields.
Zero allowances, disabled on-demand billing and absent data remain distinct;
pooled team limits are not treated as personal spend limits.
Monetary billing metadata is an optional app-owned extension of account quotas;
legacy quota frames remain valid. Native reads reject a changed credential,
and the daemon discards responses after provider disablement, disconnection or
authentication changes. The renderer waits for a fresh read before showing stored
monetary balances and drops responses after the account or menu lifecycle changes.
Explicit login owns a cancellable process group. Connection observations never
enable Cursor, and new-work admission refreshes authentication before selection.
Observed logout, expiry, account or team changes close cached native sessions and
settle pending callbacks. Same-account reconnection can rehydrate only the saved
workspace-validated session; a changed identity requires explicit history selection.
Each agent owns a native ACP process through the shared ACP connection.
The host serializes prompts and projects text, thoughts, tool updates, structured
file changes, embedded resources and images into a Cursor-owned revisioned replica. App developer instructions travel in prompt
context blocks; the renderer receives only app-owned messages. Quick Chats use
private working directories. Grok Build selects `plan` or `default` with ACP `session/set_mode` and verifies the mode update. Legacy Cursor selects a catalog mode before
prompt admission and restores agent mode for a normal follow-up. Continuation
uses the saved native session and the same serialized prompt path. Model selection preserves native config values
and requires a matching native acknowledgment before prompt admission;
trusted local attachments become native content blocks. Configured model choice
is not evidence of the served model or billing. Permission callbacks enter the daemon request registry and become once-only app
tool confirmations. Duplicate and stale responses are rejected, and interruption
or teardown cancels pending callbacks. Plan-mode Markdown and native plan proposals
open the shared sidebar review, including interactive choices and section comments.
Completed Markdown proposals use follow-up prompts for revision and implementation;
blocking native proposals receive the decision through their existing request.
Revision feedback includes saved comments and confirmed choices. Native request
cancellation settles its review; saved content survives restart without reviving
a process-owned approval callback. The session-injected
Korus MCP server is preapproved only through a current-turn tool-call identity,
using the native once-only option. Display titles, other MCP servers and native
shell/file tools do not grant that authorization. Native edits
can bypass permission callbacks, so permission choices do not establish full edit
prevention. Structured questions map displayed choices back to native option
identities and reject ambiguous or stale answers. Native plan entries and todo
updates remain observed metadata. Todo extensions accept both request and
notification framing; requests acknowledge only the validated projected state.
Unsupported blocking extensions are cancelled.
Image-extension requests and notifications can display an observed workspace
image after bounded, contained file validation. Suggested paths do not establish
generation success; missing, replaced or outside files produce no media. These
observations are live presentation, without historical freshness claims.
Per-agent app and
hosted MCP endpoints use the shared session bridge with identity scoped in each
child process; this does not establish approval-free native tool execution.

Explicit quota-exhaustion RPC failures end the turn without closing its usable
session or marking the account signed out. Known future reset metadata permits
the shared one-shot continuation policy; missing reset data leaves retry manual.
Congestion, generic throttling and unknown diagnostics do not invent quota state.

## Code review

Code review uses the shared prompt-and-MCP workflow: inspection, finding discussion,
selected remediation and follow-up rounds run in the reviewer conversation.
Each review scope supplies its own Korus MCP endpoint and tool list, including
reviewer skill loading and finding reporting. Normal application and hosted MCP
endpoints are replaced for the review scope and restored for normal conversation.
The native conversation reference, model and reasoning selection are retained;
cancellation, permissions and execution accounting use the normal Cursor turn path.
With steering fallback enabled, the pending review follows the replacement turn
in the same review scope; an interrupted segment does not finish the review.
Review scope limits Korus MCP access; permission callbacks use the conversation's
Ask/Full access choice. Native filesystem access is not isolated by review scope.

## Steering fallback

Native in-place steering is unavailable. `cursorSteeringFallbackEnabled` is an
explicit, default-off opt-in to interrupt-and-resend. The host cancels and fences
the running turn before submitting the update, attachments and selection as a
new turn in the same saved session. The interrupted turn remains visible.
Opt-out, session/account/workspace changes and release are revalidated before
resend admission; concurrent steering cannot replace that operation. Every Cursor
conversation publishes its native session reference on first prompt admission,
before streamed turn events, so steering uses the saved live session in workspace
threads, Quick Chats and reviewer conversations. Catalog reads do not attach a
conversation. Capability
updates reach existing conversations when the host setting changes.

## Conversation approval policy

The shared Permissions menu offers Ask for approval and Full access. This is a
per-conversation client policy for callbacks Cursor actually sends, independent
of native Agent/Plan/Ask execution modes. Ask presents those callbacks; Full access
selects a unique native `allow_once` option automatically. Missing or ambiguous
once-only options cancel the request rather than creating a persistent allow rule.
Changing to Full access also settles existing tool-permission requests, while plan
review and questions retain their separate explicit decisions. Returning to Ask
restores prompts for subsequent callbacks without restarting the native session.
The choice is saved on the current agent and as the default for new Cursor
conversations, including Quick Chats. Existing conversations retain their saved
choice. Model selection is also retained for new conversations. These defaults
belong to Korus and do not modify shared Cursor configuration.

These choices do not establish interception of every native file operation.
Full edit-approval enforcement remains unavailable.

The extended native model catalog supplies per-model enum reasoning choices and
selected context-capacity labels. Capacity stays native descriptive metadata; it
is not used-token occupancy or an inferred percentage.
Values and config identities remain native; independent boolean thinking controls
are preserved without being relabeled as effort. A model change clears inherited
app effort. Reusing a confirmed model avoids repeating its setter, protecting
native thought settings from model-default resets when effort is explicitly null.
Admission validates the selected model's live controls and setter acknowledgments,
checks mode after effort, then verifies the complete selection before prompting.
Failed acknowledgments require confirmed model selection before another prompt.
Only a typed method-not-found response permits fallback to the session catalog;
authentication, policy, transport and malformed-catalog failures remain failures.

Interactive prompt requests have no wall-clock deadline: long-running execution
and human approval/review waits settle through completion, explicit interruption
or process failure. Setup/control requests and cancellation retain bounded
deadlines. A conversation process/protocol failure closes that session and keeps
its terminal replica; it does not change the provider's authentication observation.
A subsequent request validates authentication and reloads the saved session.
Only native authentication, team-change or ACP-policy failures publish a
disconnected observation.

Cancellation waits for prompt settlement and a bounded, workspace-filtered
`session/list` round trip before admitting the next prompt. This drains buffered
cancelled-turn updates without retaining history metadata. The handshake requires
that advertised native capability. Process teardown bounds non-cooperative
cancellation. A lost process keeps its terminal replica rather than silently
creating a replacement conversation. A fresh host loads persisted native session
references after checking workspace ownership against the native catalog. Replay
hydrates a fresh replica, generates no live execution observations, and leaves
unreported timestamps unknown. A presentation journal under the selected home
restores authored prompt content and attachment parts only when native replay
text exactly matches an admitted prompt. Workspace-filtered history listing
does not create a session; explicit resume validates and hydrates its replacement
before adopting it, and provides recovery from a lost process. Stored message
reads use validated replay without changing the active session or emitting usage. Known team-switch and
policy markers produce fixed safe errors and disconnected observations; raw
diagnostics and URLs are discarded.

Cursor live turns emit execution observations to the local usage ledger. The
daemon measures working time and time to first assistant output; release and
shutdown settle active executions as interrupted. Snapshot reads do not count as
executions. Optional final ACP `usage` is interpreted as cumulative session
consumption, separately from `usage_update` context occupancy and account billing.
Validated input, output and cache buckets become execution deltas; cached input
is included once, and reasoning remains a subset of output. Repeated counters
add no tokens. A cold resume, missing/invalid sample or decreasing counter requires
a new baseline before attribution, preventing replay or an unmeasured gap from
being charged to the next turn. Incomplete cache breakdowns remain unknown.
This counter convention matches the cumulative ACP integration; protocol variants
with per-turn usage require explicit qualification rather than automatic inference.
The qualified native CLI supplies no usage fields, so its analytics retain unknown
token counts. The driver declares `reportsTokens: false`; analytics retains turns and measured TTFT, and omits token and output-speed entries. Optional handler coverage does not establish native emission.
Timing measurements are attributed to the native-acknowledged model selection
captured at prompt admission, including its native default when no override is supplied.
That selection remains stable for the turn even if later native configuration changes.
It does not establish the served model or billing tier. Billable request coverage
and API cost remain unknown from session totals; context occupancy and cumulative USD cost never become billable requests.
The ledger projects Cursor rows through the shared provider-name
telemetry contract. Collectors must have the provider-name migration before
clients send additional providers; uploads do not negotiate provider admission.

Updates inspect native `about --format json` metadata and use native `update`
through the shared consent and idle scheduler. Child environments explicitly
clear ambient Cursor credentials even when PATH discovery merges environments.
Existing-home login and updates preserve native conversation identities. Saved
private contexts expose version inspection and manual updates. Update admission
rechecks the selected home before executing, preventing a second installation
under a private home.

## Verification boundaries

Multi owns the native CLI and ACP lifecycle, including login, history, streaming,
model selection, fallback steering, permission responses and usage normalization.
Its scripted tests exercise those protocols. The [native qualification record](../plans/cursor.md#native-acceptance-evidence)
describes the builds and live scenarios measured.

Korus verifies the application behavior against the harness contract.

- [Setup and updates](../client/backend/src/cursor/__tests__/connection.spec.ts)
  cover executable discovery, saved private homes, updater credentials and
  publication of the steering preference.
- [Session workflows](../client/backend/src/__tests__/server-session-requests.spec.ts)
  cover first-prompt attachment, persisted choices, steering and plan decisions.
  [Driver admission](../client/backend/src/__tests__/driver-capability-boundary.spec.ts)
  checks refusal when an operation is unavailable.
- [Review workflows](../client/backend/src/__tests__/server-code-review-requests.spec.ts)
  cover scoped tools, remediation, subsequent rounds and conversation retention.
- [Quota scheduling](../client/backend/src/__tests__/server-auto-resume.spec.ts)
  requires a known reset for automatic continuation. A billing cycle alone
  cannot establish when a turn can resume. [Usage accounting](../client/backend/src/usage/__tests__/server-usage.spec.ts)
  keeps missing usage and unmeasured costs distinct from zero.

Native edits can bypass permission callbacks. A saved session can be reopened
after a process failure or same-account sign-in, without automatically retrying
in-flight work. Native structured questions and a live exhausted-account reset
cycle remain unqualified. Plan-sidebar choices work independently of native
questions. Companion and sharing admission retain their existing restrictions.
