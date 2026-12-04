# Native-only terminal (local 1.3.0)

Pi Studio now has one terminal form: xterm connected directly to a local PTY.
There is no separate command editor, draft shelf, completion picker, or terminal
input-style setting. Shell editing, history, completion, continuation prompts,
Ctrl+C, password input, and interactive programs all use the user's native shell.

## Removed paths

- Renderer command drafts, command history, command submission, completion UI and
  draft handoff/mode-switch transactions, plus their CSS and translation strings.
- The `terminalInputStyle` preference, Terminal settings category, preload/IPC
  submission/completion/style-switch/interrupt methods, and fixed-editor protocol.
- Zsh prompt replacement, completion initialization/overrides, dispatch key
  bindings, socket commands, buffer snapshots, and mode switching.

On boot, a saved `terminalInputStyle` is ignored and removed from in-memory
preferences; the next normal preference save drops it from disk. Stale patches
cannot reinstate it. No operator preferences are rewritten by development tests.
Font size, workspace/session preferences, and unrelated settings are retained.

## Preserved behavior and limits

- Native PTY shell startup, inherited environment, temporary terminal ownership,
  process-tree shutdown, bounded output/acknowledgement and input backpressure.
- Font controls, output clear/copy/paste/quote, hidden sessions, workspace naming,
  Conda/virtualenv badges and running/ready indicators.
- Shell integration is **read-only metadata** over an authenticated local socket:
  prompt context, generation, working directory and bounded environment names.
  Command status/duration is still printed by the shell on the PTY. The adapter
  never replaces PS1/RPROMPT or initializes/replaces the user's completions.
- Shell input is not copied into metadata, AI context or session history. Standard
  shell-managed history remains under the user's shell configuration.
- Input remains ordered across prompt/program state changes; UTF-16 chunks never
  split surrogate pairs. Queued input is bounded at 64 KiB; explicit clipboard
  pastes are bounded at 60 KiB. The old separate editor's 4096-byte command limit
  is gone.
- Renderer reload preserves the live shell and its line buffer, but acknowledged
  PTY output is not a persisted terminal-screen snapshot. App quit stops temporary
  terminals rather than restoring them on the next launch.

## Verification

Native PTY integration, renderer/service/channel unit tests, and desktop tests
cover the default and legacy preferences (`shelf`/`native`), no retired APIs or
settings, renderer reload with an unexecuted line, native completion, password
privacy, continuation, Ctrl+C, environment activation/deactivation, resizing,
fonts, workspace switching, closure, and app quit. Test HOME, ZDOTDIR, preferences
and Pi sessions are disposable. `tests/terminal-zsh-probe.py` and
`tests/terminal-display-probe.py` provide independent local PTY checks.
`tests/terminal-environment-probe.py` optionally checks real Conda activation only
when an explicit `PI_STUDIO_TEST_CONDA` is supplied; it installs no packages.

The same local 1.3.0 package also includes the history/navigation fixes and the
Codex compaction transport/RPC deadline fixes described in
`resources/codex-compaction/DESKTOP-ADAPTATION.md`. Codex verification is offline;
no live service request is made. The deferred forest theme is not integrated.
