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

## Pi 1.10 / Astra 6.3: compaction output budget

A reported HTTP 400 states that `compaction_trigger` requires an explicit
`max_output_tokens` of at least **20,000**. The adapter cached a normal reply's
payload shape, including a smaller output limit, and reused it for compaction.
This is an inherited-budget error, not evidence that Astra 6.3 cannot compact.

Only the cloned compaction body now raises an explicit numeric limit to at least
20,000. Larger limits remain unchanged; an absent limit stays absent. The cached
payload, subsequent normal replies, model selection, checkpoint format, retries,
and timeouts are unchanged. Manual, threshold, and overflow share this builder.

The same six-line runtime correction was applied, with a source backup, to the
user's explicitly configured local external plugin because it owns compaction
when installed. Studio still respects external-hook precedence; distributing
this app does not rewrite other users' plugins or settings.

Verification: the added regressions failed before the fix and passed afterward.
The 36 bundled offline checks pass on Pi **1.10.0** and **1.5.0**; the maintained
external plugin passes 16 checks on 1.10.0. Three Electron regressions cover both
adapters with an actual native 2,000-token ordinary payload, the 20,000-token
compaction floor, checkpoint persistence/reload/replay, no duplicate request,
unchanged subsequent reply limits, and generic compaction UI/cancellation.
Transport is intercepted and uses fake credentials; no real Codex request or
user conversation is sent. Live confirmation requires retrying the affected
session after reloading idle extensions or restarting Studio.

Local package (version unchanged):
`dist/local-1.3.2-compaction-output-budget/Pi-Studio-1.3.2-mac-arm64.dmg`.
The unpacked adapter was byte-compared with the source; app version/build,
ad-hoc signature, and DMG integrity were checked. No GitHub publication or
installation was performed; earlier local artifacts remain unchanged.
