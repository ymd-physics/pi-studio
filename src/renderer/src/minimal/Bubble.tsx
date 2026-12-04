import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GripVertical } from 'lucide-react'
import { bubbleGroups, bubblePadding, bubbleRailHeight, bubbleRailWidth, bubbleScale } from '../../../../packages/shared/bubble'
import type { BubbleGroup, BubbleLayout, BubbleState } from '../../../../packages/shared/bubble'
import { resolveTheme } from '../../../../packages/shared/themes'
import { uiText } from '../../../../packages/shared/language'
import { LanguageContext } from './language'
import { StatusIcon, StatusRail, statusLabels } from './StatusRail'
import { BubbleRequest } from './BubbleRequest'
import { useActivityMotion } from './useActivityMotion'
import './bubble.css'

export function Bubble() {
  useActivityMotion()
  const api = window.bubble
  const [data, setData] = useState<BubbleState>({ language: 'en', sessions: [] })
  const t = uiText(data.language)
  const groups = useMemo(() => bubbleGroups(data), [data])
  const [active, setActive] = useState<BubbleGroup | null>(null)
  const activeRef = useRef<BubbleGroup | null>(null)
  const [layout, setLayout] = useState<BubbleLayout>({ x: 16, y: 16, panelX: 76, panelY: 16, width: 296, height: 348, side: 'right' })
  const [ready, setReady] = useState(false)
  const [panelTop, setPanelTop] = useState(16)
  const [error, fail] = useState('')
  const rail = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null)
  const hideTimer = useRef<ReturnType<typeof setTimeout>>()
  const holdTimer = useRef<ReturnType<typeof setTimeout>>()
  const drag = useRef<{ id: number; start: {x:number;y:number}; last: {x:number;y:number}; started: boolean; moving: boolean }>()
  const [held, setHeld] = useState(false)
  const refreshHit = useRef<() => void>(() => {})
  const scale = bubbleScale(data.size)
  const height = Math.ceil(bubbleRailHeight(groups.length) * scale)
  const selected = groups.find(group => group.key === active)
  const cancelHide = () => { clearTimeout(hideTimer.current); hideTimer.current = undefined }
  const close = () => { cancelHide(); activeRef.current = null; setActive(null) }
  const open = (kind: BubbleGroup) => { cancelHide(); activeRef.current = kind; setActive(kind) }

  useEffect(() => {
    let live = true, revision = 0
    const refresh = () => {
      const current = ++revision
      void api.state().then(value => { if (live && current === revision) setData(value) }).catch(e => { if (live) fail(String(e)) })
    }
    const off = api.changed(refresh); refresh()
    return () => { live = false; off() }
  }, [api])
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => {
      const theme = resolveTheme(data.theme?.mode, media.matches, data.theme?.day, data.theme?.night)
      document.documentElement.dataset.theme = theme
      document.documentElement.classList.toggle('dark', theme === 'dark' || theme === 'ocean')
    }
    update(); media.addEventListener('change', update)
    document.documentElement.lang = data.language
    return () => media.removeEventListener('change', update)
  }, [data.theme?.mode, data.theme?.day, data.theme?.night, data.language])
  useEffect(() => api.position(setLayout), [api])
  useLayoutEffect(() => {
    let live = true
    void api.layout(height).then(value => { if (live) { setLayout(value); setReady(true) } }).catch(e => { if (live) fail(String(e)) })
    return () => { live = false }
  }, [api, height, scale])
  useEffect(() => { if (active && !selected) close() }, [active, selected])
  useLayoutEffect(() => {
    if (!selected || !panel.current || !rail.current) return
    const button = rail.current.querySelector(`[data-kind="${selected.key}"]`)
    if (!button) return
    const max = window.innerHeight - panel.current.getBoundingClientRect().height - bubblePadding
    setPanelTop(Math.max(bubblePadding, Math.min(max, button.getBoundingClientRect().top - 8 * scale)))
  }, [selected, layout, scale])
  useEffect(() => {
    // macOS forwards mousemove through the transparent native strip. Derive hit
    // regions and hover from that event too, not only pointerenter on an active window.
    let previous: boolean | undefined, last: {x:number;y:number} | undefined
    const check = () => {
      if (drag.current) return
      if (!last) {
        if (previous !== false) { previous = false; void api.hit(false).catch(() => {}) }
        return
      }
      const target = document.elementFromPoint(last.x, last.y)
      const button = target?.closest<HTMLButtonElement>('.state-button')
      const inPanel = target?.closest('.activity-panel,.hover-bridge')
      if (button) {
        clearTimeout(hideTimer.current); hideTimer.current = undefined
        const kind = button.dataset.kind as BubbleGroup
        if (activeRef.current !== kind) { activeRef.current = kind; setActive(kind) }
      } else if (inPanel) { clearTimeout(hideTimer.current); hideTimer.current = undefined }
      else if (!hideTimer.current) {
        hideTimer.current = setTimeout(() => { hideTimer.current = undefined; activeRef.current = null; setActive(null) }, 160)
      }
      const interactive = !!target?.closest('.activity-rail,.activity-panel,.hover-bridge,.bubble-error')
      if (interactive !== previous) { previous = interactive; void api.hit(interactive).catch(() => {}) }
    }
    const move = (e: MouseEvent) => { last = { x: e.clientX, y: e.clientY }; check() }
    const leave = () => {
      last = undefined
      check()
      if (!hideTimer.current) hideTimer.current = setTimeout(() => { hideTimer.current = undefined; activeRef.current = null; setActive(null) }, 160)
    }
    refreshHit.current = check
    document.addEventListener('mousemove', move); document.documentElement.addEventListener('mouseleave', leave)
    return () => { document.removeEventListener('mousemove', move); document.documentElement.removeEventListener('mouseleave', leave); clearTimeout(hideTimer.current); void api.hit(false).catch(() => {}) }
  }, [api])
  useEffect(() => { refreshHit.current() }, [layout, groups, active])
  useEffect(() => () => { clearTimeout(holdTimer.current); clearTimeout(hideTimer.current) }, [])

  const moveDrag = () => {
    const g = drag.current
    if (!g?.started || Math.hypot(g.last.x - g.start.x, g.last.y - g.start.y) < 3) return
    g.moving = true; close()
    void api.drag('move', g.last).catch(e => fail(String(e)))
  }
  const endDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const g = drag.current
    if (!g || event.pointerId !== g.id) return
    clearTimeout(holdTimer.current); drag.current = undefined; setHeld(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (g.started) void api.drag('end', g.last).catch(e => fail(String(e)))
    refreshHit.current()
  }
  const selectedIndex = groups.findIndex(group => group.key === active)
  return <LanguageContext.Provider value={data.language}><main onKeyDown={e => { if (e.key === 'Escape') close() }}>
    <StatusRail railRef={rail} groups={groups} active={active} onOpen={open} onRestore={() => void api.restore().catch(e => fail(String(e)))}
      style={{ left: layout.x, top: layout.y, transform: `scale(${scale})`, visibility: ready ? 'visible' : 'hidden' }}
      grip={<button className={`drag-handle ${held ? 'is-held' : ''}`} aria-label={t('Hold to drag status window')}
        onContextMenu={e => e.preventDefault()}
        onPointerDown={e => {
          if (e.button !== 0) return
          e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId)
          const g = { id: e.pointerId, start: { x: e.screenX, y: e.screenY }, last: { x: e.screenX, y: e.screenY }, started: false, moving: false }
          drag.current = g
          holdTimer.current = setTimeout(() => {
            setHeld(true)
            void api.drag('start', g.start).then(() => {
              if (drag.current !== g) { void api.drag('end', g.last).catch(() => {}); return }
              g.started = true; moveDrag()
            }).catch(e => { drag.current = undefined; setHeld(false); fail(String(e)) })
          }, 180)
        }}
        onPointerMove={e => { const g = drag.current; if (g && e.pointerId === g.id) { g.last = { x: e.screenX, y: e.screenY }; moveDrag() } }}
        onPointerUp={endDrag} onPointerCancel={endDrag}><GripVertical size={16} /></button>} />
    {selected && ready && <>
      <div className="hover-bridge" aria-hidden="true" style={{ left: layout.side === 'left' ? layout.panelX + layout.width : layout.x + bubbleRailWidth * scale, top: layout.y + (30 + selectedIndex * 28) * scale, width: 8 * scale, height: 40 * scale }} onMouseEnter={cancelHide} />
      <aside ref={panel} id="activity-details" className="activity-panel" data-side={layout.side} style={{ left: layout.panelX, top: panelTop, width: layout.width / scale, maxHeight: layout.height / scale, transform: `scale(${scale})` }} onMouseEnter={cancelHide}>
        <header><div><StatusIcon kind={selected.key} stale={selected.stale} /><strong>{t(statusLabels[selected.key])}</strong></div><small>{selected.items.length}</small></header>
        <div className="activity-list">{selected.items.map(item => <section className="activity-item" key={'handle' in item ? item.handle : `terminal:${item.id}`} data-item-id={'handle' in item ? item.handle : `terminal:${item.id}`}>
          <strong>{item.name || t('Untitled conversation')}</strong><span>{item.workspace}</span>
          {'handle' in item && item.request && <BubbleRequest key={`${item.epoch}:${item.request.id}`} session={item} api={api} />}
        </section>)}</div>
      </aside>
    </>}
    {error && <div className="bubble-error" role="alert" style={{ left: layout.x, top: Math.min(window.innerHeight - 40, layout.y + height + 4) }}>{error}</div>}
  </main></LanguageContext.Provider>
}
createRoot(document.getElementById('root')!).render(<Bubble />)
