import type { CSSProperties, ReactNode, Ref } from 'react'
import { Circle, GripVertical, LoaderCircle, MessageCircleMore, PanelsTopLeft } from 'lucide-react'
import type { bubbleGroups, BubbleGroup } from '../../../../packages/shared/bubble'
import { useUiText } from './language'
import { SubagentActivityIcon } from './SubagentActivityIcon'
import { TerminalStatusIcon } from './TerminalStatusIcon'
import './status-rail.css'

export const statusLabels: Record<BubbleGroup, string> = { active: 'Ready', working: 'Working', subagents: 'Subagents active', waiting: 'Waiting for your response', terminal: 'Normal terminals', terminalRunning: 'Busy terminals' }
export function StatusIcon({ kind, stale = false }: { kind: BubbleGroup; stale?: boolean }) {
  return <span className={`status-glyph is-${kind}`} aria-hidden="true">
    {kind === 'active' ? <Circle size={10.8} fill="currentColor" strokeWidth={0} />
      : kind === 'working' ? <LoaderCircle size={12} className="spin" />
      : kind === 'subagents' ? <SubagentActivityIcon stale={stale} />
      : kind === 'waiting' ? <MessageCircleMore size={14} />
      : <TerminalStatusIcon state={kind === 'terminalRunning' ? 'running' : 'ready'} />}
  </span>
}

// Both the native window and Preferences render this rail at the same scale.
export function StatusRail({ groups, active, onOpen, onRestore, grip, railRef, style, preview = false }: {
  groups: ReturnType<typeof bubbleGroups>; active?: BubbleGroup | null
  onOpen?(kind: BubbleGroup): void; onRestore?(): void; grip?: ReactNode
  railRef?: Ref<HTMLDivElement>; style?: CSSProperties; preview?: boolean
}) {
  const t = useUiText()
  return <div ref={railRef} className="activity-rail" role="group" aria-label={t('Session activity')} style={style}>
    {grip ?? <button className="drag-handle" disabled={preview} aria-label={t('Hold to drag status window')}><GripVertical size={16} /></button>}
    <div className="rail-divider" />
    <div className="state-buttons">{groups.map(group => <button key={group.key} className="state-button" data-kind={group.key} disabled={preview}
      aria-label={`${t(statusLabels[group.key])} · ${group.items.length}`} aria-expanded={onOpen ? active === group.key : undefined} aria-controls={onOpen ? 'activity-details' : undefined}
      onMouseEnter={() => onOpen?.(group.key)} onFocus={() => onOpen?.(group.key)}>
      <StatusIcon kind={group.key} stale={group.stale} /><span className="state-count">{group.items.length}</span>
    </button>)}{!groups.length && <span className="rail-empty" aria-label={t('No active sessions')}>—</span>}</div>
    <div className="rail-divider" />
    <button className="return-studio" disabled={preview} aria-label={t('Return to Studio')} onClick={onRestore}><PanelsTopLeft size={16} /></button>
  </div>
}
