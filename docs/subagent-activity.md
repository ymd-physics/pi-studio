# Subagent session activity

Local 1.3.0 uses the accepted **three-dot orbit** for parent sessions that are idle but still have unresolved child work. It appears in the session sidebar (16px), collapsed workspace summary (12px), and bubble list (16px). The bubble's corresponding arc uses three small dots along its existing path; its π, window size, segment geometry and permission badge remain unchanged.

## Display is not execution

`DesktopService.status()` continues to describe the parent writer's lifecycle and execution. Do not add child activity to this method: it also controls `assertIdle`, streaming, prompts and operation admission.

`packages/shared/session-activity.ts` separately derives a bounded `{ count, stale }` projection and the shared display priority:

1. A closed/inactive parent stays inactive, regardless of old child records.
2. A real parent request gets the permission/response icon.
3. Parent working gets the existing spinner.
4. Otherwise unresolved children get the three-dot icon.
5. Otherwise the parent is ready.

The existing normalized `running`, `queued`, `waiting` (including needs-attention), `paused` and `unknown` states count as unresolved. `complete`, `failed` and `stopped` do not. This is an activity/reminder indicator, not a claim that a queued or paused process is consuming CPU. Unknown omitted entries do not manufacture a child count.

Completion/failure removes the activity immediately, even while the result card is still visible for its existing 10-second dismissal period. Do not derive activity from visible cards or the focus card's attention count: failed cards also belong to that attention group.

## Updates and cost

The existing native status widget remains authoritative and is guarded by session identity/epoch. The backend updates the full card status as before and emits `desktop_session_activity` only when the count or stale flag changes. This control event updates the running-session projection and notifies the bubble **without rescanning disk history**. Main execution changes still use the existing `desktop_sessions_changed` path.

No new status polling, model query, artifact scan, child launch or animation timer is added. The existing optional plugin status bridge owns its bounded status refresh. Workspace summaries count parent sessions once, not children; permission, parent working, child activity and ready are mutually exclusive. Terminals remain separate.

## Motion and stale data

The list/summary icon shares one SVG: three equally sized solid dots rotate at a constant 2.8-second period. Shape, color and size do not pulse. CSS alone animates it. Stale status keeps the last reported activity and pauses the child animation; it does not affect a confirmed parent spinner. If every child-active session in a collapsed workspace is stale, that workspace's child icon also pauses.

`useActivityMotion` reuses native presentation and document visibility signals to pause new activity motion in hidden/minimized Studio windows. Bubble motion follows its own visible document. System reduced-motion leaves a static three-dot silhouette and a static colored orb segment. No native title tooltip is added to the bubble.

Adding the fifth summary category requires compact spacing at narrow sidebar widths. All counts, the workspace pin and the overflow menu remain; the name can ellipsize. Real desktop regressions cover the available themes at 190/220/250/300/360px with a pinned, long workspace name.

## Verification

- Shared projection tests cover unresolved/terminal states, stale status, closed parents and priority.
- Backend tests cover hidden parents, no execution-busy changes, no history-refresh event, unchanged-summary deduplication and retired writer events.
- Renderer tests cover one-parent counts, all-stale summaries, shared SVG geometry, presentation/visibility pause, bubble summaries and permission priority.
- `tests/subagent-activity.spec.mjs` sends a simulated status widget through real isolated native RPC. It does **not** launch real children or change installed plugins/user configuration. It verifies unmounted parents, sidebar/summary/bubble updates, actual CSS motion, native parent continuation, parent permissions, stale/reduced-motion, completion and narrow geometry.
- Other regression suites retain the existing Esc cancellation, bubble restoration/renderer recovery, terminal environment/input styles and session-switch guarantees.
