import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { elapsed, type Activity } from './activity'
import { streamingRate, type StreamingSpeed } from './token-speed'
import { useUiText } from './language'

export function WorkingStatus({ active, speed, foreground = true, showSpeed = true }: {
  active?: Activity['active']; speed?: StreamingSpeed; foreground?: boolean; showSpeed?: boolean
}) {
  const t = useUiText()
  const latest = useRef(speed); latest.current = speed
  const [sample, setSample] = useState(() => ({ now: performance.now(), started: undefined as number | undefined, rate: undefined as number | undefined }))
  const row = useRef<HTMLDivElement>(null), label = useRef<HTMLSpanElement>(null), readout = useRef<HTMLSpanElement>(null)
  const [hideSpeed, setHideSpeed] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const update = () => {
      const now = performance.now(), value = latest.current
      setSample({ now, started: value?.started, rate: streamingRate(value, now) })
    }
    const visibility = () => {
      clearInterval(timer); timer = undefined
      if (foreground && active && !document.hidden) { update(); timer = setInterval(update, 500) }
    }
    visibility(); document.addEventListener('visibilitychange', visibility)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [foreground, active?.started])
  // A short native burst may end before the next 500ms tick. Publish its first
  // measurable sample immediately, then keep the normal half-second cadence.
  useEffect(() => {
    if (!foreground || !showSpeed || active?.phase !== 'Working' || !speed ||
      (sample.started === speed.started && sample.rate !== undefined)) return
    const now = performance.now(), rate = streamingRate(speed, now)
    if (rate !== undefined) setSample({ now, started: speed.started, rate })
  }, [speed, foreground, showSpeed, active?.phase, sample.started, sample.rate])
  const rate = showSpeed && foreground && active?.phase === 'Working' && speed && sample.started === speed.started ? sample.rate : undefined
  const rounded = rate === undefined ? 0 : Math.round(rate)
  const number = rounded > 0 ? String(rounded) : undefined
  useLayoutEffect(() => {
    if (number === undefined || !row.current || !label.current || !readout.current) return
    const measure = () => {
      const available = row.current!.clientWidth
      const content = label.current!.getBoundingClientRect().width + readout.current!.getBoundingClientRect().width
      setHideSpeed(content > available)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row.current); observer.observe(label.current); observer.observe(readout.current)
    return () => observer.disconnect()
  }, [number !== undefined])
  return <div ref={row} className="working" role="status" data-speed-hidden={number === undefined || hideSpeed}>
    <span ref={label} className="working-label"><LoaderCircle size={14} className="spin" />
      {active ? <span className="working-progress"><span>{t(active.phase)}</span><span className="working-separator" aria-hidden="true">·</span><span>{elapsed(sample.now - active.started)}</span></span> : t('Pi is working')}
    </span>
    {number !== undefined && <span ref={readout} className="working-speed" data-hidden={hideSpeed} aria-hidden={hideSpeed} aria-live="off">
      <span className="working-separator" aria-hidden="true">·</span><span className="working-speed-value"><span className="working-speed-number">{number}</span><small>{t('tok/s')}</small></span>
    </span>}
  </div>
}
