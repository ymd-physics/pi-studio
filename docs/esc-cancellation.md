# Esc cancellation across native input preflight

## Confirmed findings

Pi Studio implements Stop / Esc as `clear_queue` followed by `abort`. Native Pi 1.5.0 correctly cancels an already-running provider stream and an agent-level network retry backoff in isolated tests.

There was a different race before run admission:

1. `prompt`, `steer` or `followUp` enters asynchronous input processing (a hook, credential check, etc.).
2. The user stops. The native queue is emptied and `abort` responds, but that pending input has not yet become an active run / queue entry.
3. The old continuation resumes. A prompt can make a real provider request; steering / follow-up can reappear in the queue after it was cleared.

This is not just an optimistic `working` icon. The preflight reproduction observed an extra localhost HTTP request after the abort ACK, with `agent_settled.aborted === false`. A slow connection can enlarge asynchronous preparation windows, but we do not have an event trace from the user's original occurrence and cannot attribute every possible restart to this one path.

## Local bridge fix

`resources/desktop-rpc.mjs` binds a cancellation fence to every native `AgentSession` created by the existing runtime factory, including replacement sessions. It does not modify the installed Pi package or user extensions/settings.

- Abort and queue recall advance a session-local cancellation revision.
- Native prompt `preflightResult` is checked again at admission. For a cancelled `started` admission, the bridge synchronously sets native Pi's abort flag before `agent.prompt()` can dispatch to a provider.
- Do **not** await idle inside this callback: run completion is downstream of the callback, so awaiting it would deadlock. The original RPC acknowledgement and authoritative settlement events remain intact.
- Late `steer` / `followUp` admissions are cleared before their command completes.
- A cancelled, not-yet-acknowledged preflight that subsequently rejects (for example, an offline credential check) is consumed as a handled cancellation, not forwarded as a fresh prompt failure that would retire the writer. Genuine current-input errors and errors after acceptance retain their existing semantics.
- New-generation input waits only for cancelled, still-preparing admissions to finish cleanup. An already accepted model run does not block normal steering after queue recall.
- The fence is per native session. It adds no polling, retry disabling, process restart, or extra model request.

A naive "clear the queue again after a late input resolves" loses newly submitted user input if generations overlap. Unit tests reproduce that failure and require the cleanup barrier to preserve fresh input. Do not remove that barrier or serialize ordinary active runs behind it.

## Scope

Esc means **stop**, not a resumable network-level suspension. The user can explicitly submit another message after stopping; old cancelled input must not silently continue. Already performed tool/extension side effects are not rolled back. Arbitrary asynchronous extension code is not forcibly killed; the fence prevents its old native input from subsequently dispatching, and the existing RPC deadline remains in effect.

The fence is in the existing native runtime bridge (selected for stable Pi 1.4+); the reviewed and tested SDK is Pi 1.5.0. The older CLI startup route is unchanged. Frontend and backend state should continue reflecting actual native work, not hide a restart by forcing an idle indicator.

## Verification

- `src/main/minimal/rpc-cancellation.test.ts`: late admission, fresh-input preservation, repeated cancellation, normal queue recall/steering, independent sessions, callback/options/errors.
- `tests/abort.spec.mjs`: direct RPC and actual keyboard Esc during held input; held steering and follow-up; a stalled HTTP stream; HTTP 500 agent retry backoff; explicit user continuation afterward.
- The end-to-end fixtures use disposable agent/session directories and a localhost provider, not real credentials, networks or user sessions.
