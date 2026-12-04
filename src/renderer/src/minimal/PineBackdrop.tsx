import { useLayoutEffect, useRef } from 'react'

/** Paint behind the app, anchored to native geometry rather than moving the text. */
export function PineBackdrop({ surfaceKey }: { surfaceKey?: string }) {
  const backdrop = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const frame = backdrop.current
    const stack = document.querySelector<HTMLElement>('.session-stack')
    const chat = document.querySelector<HTMLElement>('.session-view:not([hidden]) .chat-area')
    if (!frame || !stack) return
    let column: HTMLElement | null = null
    const measure = () => {
      const bounds = (column ?? stack).getBoundingClientRect()
      frame.style.setProperty('--pine-read-left', `${bounds.left}px`)
      frame.style.setProperty('--pine-read-right', `${bounds.right}px`)
    }
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    const connect = () => {
      const next = chat?.querySelector<HTMLElement>('.reading-column') ?? null
      if (column !== next) {
        if (column) resize?.unobserve(column)
        column = next
        if (column) resize?.observe(column)
      }
      measure()
    }
    resize?.observe(stack)
    // Only observe the chat area's direct children: empty/loading/conversation
    // mounts, not every streaming text delta, math/code render or disclosure.
    const mounts = chat ? new MutationObserver(connect) : undefined
    if (chat) mounts?.observe(chat, { childList: true })
    connect()
    window.addEventListener('resize', measure)
    return () => { resize?.disconnect(); mounts?.disconnect(); window.removeEventListener('resize', measure) }
  }, [surfaceKey])
  return <div className="pine-backdrop" ref={backdrop} aria-hidden="true"><div className="pine-reading-mist" /></div>
}
