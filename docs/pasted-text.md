# Compact long-text pastes

The conversation composer collapses plain-text clipboard pastes exceeding **1,000
UTF-16 characters or 10 lines**, matching the installed Pi CLI's folding threshold.
Short text keeps Chromium's ordinary paste behavior. Clipboard files/images retain
the existing attachment path and take precedence over text folding.

- English marker: `[Paste #1 · 408 tokens]`; Chinese: `[粘贴 #1 · 408 词元]`.
- Token counts use the same chars/4 estimate as live output speed, rounded up.
  No tokenizer, model call, polling or background worker is added.
- Each actual paste is tracked by a range and payload, not by interpreting every
  marker-looking string. Multiple pastes preserve their inline order. Literal
  markers typed or pasted as text do not silently expand, and pasted payloads are
  not recursively interpreted.
- The parent SessionView and local draft storage always hold expanded plain text.
  Sending, steering, follow-up, command routing and message rendering continue to
  receive the ordinary full draft; presentation markers are never transmitted.
  Normal input trimming and existing large-history display budgets are unchanged.
- Deleting a marker removes its payload. Left/right and deletion keys treat it as
  a unit; inserting at an interior caret moves the insertion after the marker,
  rather than silently replacing hidden text. Copy/cut of a selected marker uses
  the original text, not its display label.
- Double-click opens a **read-only original-text preview**. This deliberately does
  not replace the main textarea with a large multiline editing transaction. Close
  or Escape returns to the compact draft. No separate editing workflow is added.
- The native textarea remains in place. A presentation-frame cache associates
  native undo/redo endpoints with their original payloads (up to 100 frames and an
  approximate 8 MiB string budget, excluding indispensable current content).
  Unknown/expired endpoints are rejected rather than sent as unresolved markers.
  Payload strings are shared between frames, not recopied per keystroke.
- Changes of native session owner or externally replaced draft reset the display
  projection. Restart/page reload restores the complete plain-text draft, without
  requiring a hidden-payload registry to survive; restored text may be uncollapsed.

## Verification

Typecheck and production build pass. **64 related unit tests** and **5 Electron
cases** pass: threshold boundaries, multiple ranges, literal/recursive marker
safety, caret insertion, copy/cut and undo/redo, Chinese labels, owner changes,
normal commands/IME, native attachment clipboard handling, warm switching,
resume/clone/deletion and general native session continuation.

The new Electron case uses a synthetic clipboard event plus Chromium's real text
editing transactions, actual pointer double-click, and native undo/redo. It checks
that draft storage and the localhost provider receive both complete original
pastes, the sent message contains the original text rather than labels, and a page
reload preserves an unsent full draft. It neither reads the user's clipboard nor
contacts a remote model. Local screenshot: `test-results/long-paste-compact.png`.

The initial local **1.3.2** paste preview package remains at
`dist/local-1.3.2-pasted-text/Pi-Studio-1.3.2-mac-arm64.dmg`.
The release package also includes the later Codex compaction budget fix and all
existing 1.3.1 fixes; see [1.3.2 release notes](releases/1.3.2.md).
Packaging reuses functional verification rather than rerunning the full suite.
The app is never installed automatically, and earlier installers remain unchanged.
