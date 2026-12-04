import './subagent-activity-icon.css'

/** The same three-dot silhouette in the sidebar, workspace summary and bubble. */
export function SubagentActivityIcon({ size = 16, stale = false }: { size?: number; stale?: boolean }) {
  return <svg className="subagent-activity-icon" data-stale={stale} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
    <g className="subagent-activity-orbit" fill="currentColor">
      <circle cx="10" cy="4.5" r="1.65" />
      <circle cx="14.763" cy="12.75" r="1.65" />
      <circle cx="5.237" cy="12.75" r="1.65" />
    </g>
  </svg>
}
