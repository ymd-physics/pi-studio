# Bundled Codex compaction

Source: the user's `Pi-Version-Manager/packages/pi-codex-compaction`, based on
`@ogulcancelik/pi-codex-compaction` 0.1.6 (MIT, Can Celik), with the local
`tools-compat` patch. `LOCAL-SOURCE.json` records the upstream/local source hashes;
those hashes describe the **input**, not the adapted Desktop files. Original
`native-compaction.ts` SHA-256: `e4fb9dd3230e313c8ea19e2a6ba040826cca96c88e1ade484ac672938cf3ddcc`.

Kept: native session details/checkpoint format, Codex request/response conversion,
64k retained-user-message budget, encrypted checkpoint replay, active-tool and
grammar compatibility, native auth resolution, retry policy, and native hooks.

Desktop adaptations:
- New small entrypoint instead of terminal rendering and pre-0.84.4 fallback.
- Pi >=1.4 stable-version gate; exact Codex provider/API and official endpoint only.
  Model admission is shared with the allowance UI through
  `packages/shared/codex-model.ts` (included alongside this adapter in the unpacked app).
  Unrelated/absent models leave compaction to Pi; quota errors do not disable Codex
  compaction, and incompatible encrypted checkpoints still fail closed.
- Native loader policy defers remote compaction to any installed compaction hook.
  Replay is deterministic/idempotent with the original plugin; it always validates
  recognized checkpoints rather than guessing that another provider hook owns them.
- RPC status reporting and protection against replay/compaction with a different
  model or endpoint. No translation of encrypted state to ordinary summaries.
- Redirect rejection, **300-second whole-operation timeout** (shared across all
  attempts and retry waits), 16 MiB response limit, capped retry delays, and
  corrected missing `retry-after-ms` parsing. Manual, threshold, and overflow
  compaction use the same transport and deadline.
- `response.completed` / `response.done` ends SSE consumption immediately; do not
  wait for the server to close the connection or parse post-terminal bytes. Exactly
  one encrypted compaction item is still required. EOF without a terminal event is
  still a retryable failure. Cancellation interrupts an idle reader; body cleanup
  is best-effort and cannot delay success, failure, or cancellation.
- Desktop RPC allows 600 seconds for both `compact` and `prompt` acknowledgement.
  Native prompt preflight can auto-compact before acknowledging `started`, and an
  extension `/compact` handler can finish before acknowledging `handled`. Keeping
  the old 120-second prompt deadline would kill a healthy 145-second compaction
  even with the transport fix. Other RPC deadlines are unchanged.

Tests: `PI_CORE_ROOT=/absolute/path/to/pi-coding-agent node --test tests/codex-compaction.test.mjs`
from the repository root. Tests use mocked transport and native in-memory sessions.
The offline regressions simulate a result at 145 seconds, completion with a
connection that stays open, hanging cleanup, cancellation, retry budget exhaustion,
fragmented UTF-8/CRLF, invalid checkpoints, and native hook admission/replay. No
chat content, credentials, or encrypted checkpoints are added to diagnostic logs.
`tests/codex-compaction.spec.mjs` runs the real native runtime via Electron with an
offline transport fixture that deliberately keeps the bundled SSE connection open;
it verifies checkpoint persistence/replay and stream cancellation. Service tests
also cover RPC acknowledgement deadlines. These tests do not establish live Codex
availability or reproduce the reporter's actual server timing; live confirmation
still requires retrying the affected session. This fix is included in the new local
1.3.0 native-terminal/Codex package; older local DMGs are retained unchanged.
Terminal continuation requires this adapter (alone) or the compatible original
plugin; no extension is auto-installed in the user's Pi. Existing external
compaction hooks still take precedence; this fix does not patch their transport.
