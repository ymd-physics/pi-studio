import { bubbleGroups, bubbleGroupOrder, bubbleRailHeight, bubbleRailWidth, bubbleScale, bubbleSizes, type BubbleSize } from '../../../../packages/shared/bubble'
import { StatusRail } from './StatusRail'
import { useUiText } from './language'

export const bubbleSizeLabels: Record<BubbleSize, string> = { small: 'Small', standard: 'Standard', medium: 'Medium' }
// Always show all six categories, even when Studio has no sessions open.
const groups = bubbleGroups({ language: 'en', sessions: [
  { handle: 'ready', epoch: 1, workspace: '', name: '', status: 'active' },
  { handle: 'working', epoch: 1, workspace: '', name: '', status: 'working' },
  { handle: 'child', epoch: 1, workspace: '', name: '', status: 'active', subagentActivity: { count: 2, stale: false } },
  { handle: 'waiting', epoch: 1, workspace: '', name: '', status: 'working', request: { id: 'q', method: 'confirm', title: '', message: '', options: [] } },
], terminals: [
  { id: 'ready', workspace: '', name: '', state: 'ready' },
  { id: 'busy', workspace: '', name: '', state: 'running' },
] })

export function BubbleSizePreview({ size = 'small', onChange }: { size?: BubbleSize; onChange(size: BubbleSize): void }) {
  const t = useUiText(), scale = bubbleScale(size)
  const width = bubbleRailWidth * scale, height = bubbleRailHeight(bubbleGroupOrder.length) * scale
  return <>
    <div className="pp-modes pp-bubble-sizes" role="group" aria-label={t('Floating window size')}>
      {(Object.keys(bubbleSizes) as BubbleSize[]).map(key => <button key={key} aria-label={t(bubbleSizeLabels[key])} aria-pressed={key === size} onClick={() => onChange(key)}>
        {t(bubbleSizeLabels[key])}<small>{bubbleSizes[key] * 100}%</small>
      </button>)}
    </div>
    <p className="pp-intro">{t('Preview at actual size. The floating window follows your Studio theme.')}</p>
    <div className="pp-bubble-preview" role="img" aria-label={t('Floating window preview')} data-size={size}>
      <div aria-hidden="true" style={{ position: 'relative', width, height }}>
        <StatusRail groups={groups} preview style={{ left: 0, top: 0, transform: `scale(${scale})` }} />
      </div>
    </div>
    <p className="pp-footnote">{t('Sample statuses. Only nonempty groups appear in the floating window. Icons, counts and details scale together.')}</p>
  </>
}
