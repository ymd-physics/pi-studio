# Bounded Studio history loading

Studio 1.3.0 uses the installed native Pi runtime; it does not own or rewrite the
session format or model context. Modern native-bridge installations now expose a
private, read-only history channel alongside normal Pi RPC.

## Failure and fix

A valid long session could open in terminal Pi but fail in Studio. Studio requested
all current-context messages at once; the response exceeded its 32 MiB stdout
record limit, causing Studio to kill its Pi child before displaying a snapshot.
UI folding alone could not help because transmission failed before rendering.
The old limit also depended on pipe chunking and counted UTF-16 characters rather
than UTF-8 bytes.

- Open/refresh requests only the latest **48 messages**, with a **512 KiB page
  budget**. Older messages are fetched explicitly, not eagerly in the background.
- Messages have bounded previews, measured using actual serialized UTF-8 bytes,
  not a worst-case escape multiplier that incorrectly truncated ordinary output.
  Opaque native thinking/text replay signatures are omitted from the UI projection
  without changing the native records or model context.
- Oversized text/arguments have an explicit details viewer reading one 64
  Ki-character JSON chunk at a time. Tool and thinking details remain inside their
  existing disclosures; transport truncation does not insert conversational rows
  or split tool groups. Image data is excluded from the JSON viewer and is
  available through image previews instead.
- History images initially contain descriptors, not base64 data. Visible cards
  request thumbnails; opening a lightbox requests original bytes. Reads/decodes
  are serialized, and existing raster-size/decode checks remain in force.
- The renderer keeps a contiguous browsing window of at most **192 messages / 2
  MiB of serialized message data**, evicting the opposite end while paging. The
  live tail remains separate; “Return to latest” discards the browsing window.
  These are data budgets, **not a bound on total process RSS or image bitmaps**.
- Search and supervisor-request lookup run against native context, not just the
  currently loaded page. A page-boundary tool result stays folded as a tool, using
  its recorded name/ID without inventing missing arguments; loading the preceding
  call reunites them. Raw tool output is never rendered as assistant prose.
  Oversized arguments/results are not used to compute misleading write counts or
  edit diffs. Bubble fallback titles do not change with the loaded page.
- The read-only session tree uses 96-entry summary pages, without embedded image
  payloads. Modern `get_messages`/`get_entries` desktop calls are bounded too.
- Append-only progress and semantically equivalent native projection rebuilds
  preserve cursors. Actual compaction/context replacement, reload or session
  switching invalidates old generations instead of mixing histories.
- Live message/tool events are projected **only for the native RPC subscriber**.
  Native agent state, extensions, backpressure, cancellation and model inputs are
  not replaced by those projections. The private channel waits for runtime ready.
- Stdout framing retains its 32 MiB safety bound, now enforced consistently in
  bytes before parsing, with chunk-linear buffering. Raising that limit is not
  the history-loading strategy.

The history reader preserves the previous `get_messages` semantics: the native
**current, compaction-aware context**, not every pre-compaction archive entry.
The complete native archive is neither deleted nor silently converted. Legacy
CLI-only installations retain their existing native RPC path.

## Live images and restart regressions (2026-12-04)

The original reader equated object-reference changes with history revisions.
Native Pi regenerates custom messages, summaries and context-edited messages from
its canonical session projection; unchanged payloads can therefore get new JS
objects. A no-op extension boundary handler was enough to invalidate otherwise
valid cursors and image descriptors, while a resumed session could also race
startup hooks. These failures are now reproduced without real user transcripts.

- Changed references are compared semantically, without serializing/copying the
  entire context. Actual content changes still invalidate the generation; this
  is not a fallback that silently accepts obsolete indexes.
- The private channel signals ready only after native RPC subscribes, which
  follows its awaited extension/session-start binding. The initial page no
  longer precedes startup messages while the accompanying RPC state follows them.
- Unindexed draft and tool-execution events do not advertise empty/speculative
  image references. Indexed message-end events make images readable during the
  run, without waiting for agent settlement. Direct custom-message end events
  resolve their canonical tail index despite persistence-assigned timestamps;
  their original event timestamp is retained so start/end still reduce to one
  live message. Native content and provider input are never rewritten.
- A snapshot racing streaming reconciles only matching-generation live events
  with its own indexed messages. Old-context indexes are not relabeled with the
  new generation, and newer drafts/finals are retained within the existing bound.
- Failed history navigation offers Return to latest even if the first older-page
  load failed. This recovery requests a fresh authoritative bounded snapshot,
  rather than selecting the same stale cached tail again.
- Closing/clearing/replacing a search invalidates its pending result before it
  can replace the viewport. Replacing a details reference cancels its old request,
  drops its old chunk/cursor and closes the disclosure before repainting.
- A complete standalone `js workflow` / `javascript workflow` fence linked to
  an actual inline `subagent({ workflow: true })` call now defaults to a separate
  **Workflow script** disclosure. It preserves native ordering and tool counts;
  it is not relabeled as thinking or inserted into native tool arguments. Normal
  code answers, unexecuted examples, explicit `options.script` and incomplete
  argument projections are not folded by this rule. Matching search reveals the
  script temporarily, and Collapse all details clears manual expansion.

Independent read-only subagent review identified the custom-event lifecycle,
concurrent-generation and cancelled-search cases. Parent-owned regressions
reproduced them before accepting the fixes. Review receipts are evidence, not a
claim that all possible native extensions/providers have been exercised.

The user subsequently requested production integration of **A · 松影** and a
local package at **1.3.0**. Pine Shade now replaces the retired Snow Mountain;
see `pine-theme.md` for preference migration, paint-only integration and updated
validation. The new local package includes these history fixes. Previously
delivered DMGs and installed `/Applications/Pi Studio.app` are not overwritten.

## Session navigation follow-up

- A native fork returns the selected user text and changes the session file while
  keeping the desktop handle. The renderer adopts the destination draft owner
  with that snapshot, before filling the fork text, so React batching cannot
  erase the new draft. Canceled forks preserve the source draft; clones load their
  own draft. No restored text is submitted automatically.
- Legacy `get_messages` / `get_tree` / `get_entries` calls resolve an omitted
  handle to the selected session before forwarding to the bounded history
  channel. Private history calls still require an explicit originating handle.
- Clone validation compares native messages independently of generation-scoped UI
  references: a clone must not reuse the source reader's cursors.
- The local history/navigation fix keeps application version **1.3.0**. It does
  not integrate the deferred forest theme, install the app or publish a release.

## Streamed custom-message timestamp follow-up (1.3.1)

An additional intermittent invalidation was reproduced with the installed native
Pi runtime. A custom message delivered through the agent loop (a queued extension
or subagent notification, a trigger-turn custom message, or a before-agent-start
message) is emitted to public listeners before `appendCustomMessageEntry` persists
it. Its in-memory event timestamp and persistence timestamp can differ. A later
boundary/custom-message append refreshes finalized context, replacing that message
with its canonical projection. The old comparison treated the timestamp-only
normalization as a context replacement and rotated the history generation. During
a still-running turn the renderer could retain the old cursor until settlement;
returning to latest happened to refresh it, explaining the intermittent recovery.

The history comparator now ignores **only custom-message timestamps** while still
comparing their complete remaining payload. This is shared by revision detection,
details continuation and direct-custom canonical lookup. It does not rewrite
native timestamps, suppress errors, remove generation validation, or automatically
retry stale indexes. Different content, details, custom type, display flag, other
message timestamps, compaction and positional replacement remain invalidations.
Existing message/page/image byte budgets are unchanged.

A new deterministic Electron test sends a real native before-agent-start custom
message, delays its native persistence via an extension message-end hook, then
appends a notice after a tool turn to force projection rebuilding. The next model
response is held open while the original cursor loads older history. Before the
fix its generation changes; after the fix it remains usable with no snapshot
retry or return-to-latest action. The provider is the isolated localhost fixture;
no real user transcript, credentials or delegated agents are involved.

Validation: typecheck and build pass; 48 focused history/lifecycle unit tests pass;
9 focused desktop tests pass, covering paging, running images, startup/restart,
navigation and compaction. One opt-in private-transcript test is skipped. This
closes the reproduced timestamp-normalization cause; it is not a claim that every
possible third-party extension context edit has been exercised.

## Validation

```sh
npm run typecheck
npm test
npm run build
npx playwright test
# Focused regression set:
npx playwright test tests/history-paging.spec.mjs tests/tool-images.spec.mjs tests/execution-script.spec.mjs tests/navigation.spec.mjs tests/sessions.spec.mjs tests/compaction.spec.mjs
```

With Pine Shade integrated, checks cover **543 unit tests**, **26 offline Codex/SDK tests**
against the explicitly selected installed SDK, plus the full desktop suite
(**60 passed**, **5 optional integrations/private-copy tests skipped**). Desktop
coverage includes abort/preflight/queues, restart/resume, warm workspace/session
switching, branch/clone/delete/drafts, manual compression and mocked Codex
checkpoint replay, bounded paging/search/details, running image previews,
workflow folding, background presentation and native terminal lifecycle. A final
full rerun initially exposed native bubble-interaction timeouts: a temporary probe
recorded AppKit focus arriving after panel layout/DOM readiness. Only the tests
were adjusted to wait for the native focused window before their next synthetic
pointer action (no forced clicks or product-logic changes); 15 focused repeats
and the subsequent full desktop run passed. Temporary probes were removed. Real
remote Codex requests and unconfigured optional plugins are not claimed tested.

The synthetic native fixture exceeds 32 MiB, opens with bounded pages, exercises
lazy images/content and unloaded-history search, and verifies that a subsequent
provider request still contains all fixture messages and 64 images.

An opt-in private-copy test is available via `PI_STUDIO_SESSION_PROBE_COPY`. It
copies the supplied file into an isolated profile, changes **only that test
copy's header cwd** to an isolated workspace, never submits a model request from
it, walks all current-context pages, measures renderer JS heap, and checks source
hash/mtime. Never commit real transcripts as fixtures. Packaged validation can
use `PI_DESKTOP_TEST_EXECUTABLE`; it also verifies unpacked history resources.
