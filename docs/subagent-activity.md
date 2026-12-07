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

## 1.3.1：超过八个工作流子任务时的遗漏

原生 pi-subagents 0.87.0 的公开 `asyncSnapshot` 默认每层最多八个节点，按工作流顺序截断。
已用其原生投影函数复现：前八个 thinker 全部完成、后两个 reviewer 运行时，快照仅包含
八个已完成项及 `omitted.children: 2`；旧版在这些项过期后不显示任何列表，也漏掉不完整提示。

- 只有快照明确报告子节点截断时，桥接才通过公开 RPC `status({ id })` 查询对应工作流；
  每轮最多四个工作流，合并版本为 1、`workflowRunId` 精确匹配的 `details.workflowChildren`。
  这类定向查询由插件读取自己的状态；Studio 不导入插件内部模块、直接读取运行目录或解析人类文本。
- 只补充快照缺失的明确子任务，按 workflow key / 已物化 run id 去重，保留原有 64 子节点、
  128 总卡片上限；未补全的数量继续显示为未上报。不将顶层容量计数、通知或模型文字当作运行证据。
- 补充项沿用原生状态、模型和思考强度；没有子任务时长时不冒用整个工作流的开始时间。
  这不改变启动、停止、父会话忙碌判断或子代理完成通知。
- 已知工作流仍运行时，即使可见卡片为零也继续原有刷新；保留读取期间到达的 jobs-changed
  更新，结束后补刷。正常无截断、空闲状态不增加定向读取或持续轮询。
- 若插件未返回可用明细，即使所有已知卡片均已过期，也保留「状态快照不完整」提示，
  不把缺失任务当作完成。超过查询/卡片边界、未提供结构化明细的插件仍可能只显示不完整提示。

本轮类型检查、构建和四个相关单测文件 **30 项**通过；三个相关桌面用例通过，覆盖
10 个子任务的原生桥接/后端/列表链路、失败降级与恢复、完成后消失、未发草稿保留，
以及原有布局、隐藏会话、侧栏/浮窗同步。测试使用隔离的公开 API 形状和本地提供者，
不启动真实子代理或访问科研会话。未重跑无关完整套件。

版本提升为 **1.3.1**，本轮仅本地打包，不更新 GitHub 已发布的 1.3.0。

## Verification

- Shared projection tests cover unresolved/terminal states, stale status, closed parents and priority.
- Backend tests cover hidden parents, no execution-busy changes, no history-refresh event, unchanged-summary deduplication and retired writer events.
- Renderer tests cover one-parent counts, all-stale summaries, shared SVG geometry, presentation/visibility pause, bubble summaries and permission priority.
- `tests/subagent-activity.spec.mjs` sends a simulated status widget through real isolated native RPC. It does **not** launch real children or change installed plugins/user configuration. It verifies unmounted parents, sidebar/summary/bubble updates, actual CSS motion, native parent continuation, parent permissions, stale/reduced-motion, completion and narrow geometry.
- Other regression suites retain the existing Esc cancellation, bubble restoration/renderer recovery, terminal environment/input styles and session-switch guarantees.
