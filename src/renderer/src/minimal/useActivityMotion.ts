import { useEffect } from 'react'

/** Reuse native presentation/visibility signals; never run a motion timer. */
export function useActivityMotion() {
  useEffect(() => {
    let paused = false
    const sync = () => { document.documentElement.dataset.activityPaused = String(paused || document.hidden) }
    const off = window.desktop?.onEvent(event => {
      if (event.type === 'desktop_presentation') { paused = !!event.paused; sync() }
    })
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => { off?.(); document.removeEventListener('visibilitychange', sync); delete document.documentElement.dataset.activityPaused }
  }, [])
}
