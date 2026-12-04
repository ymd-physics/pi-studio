// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SubagentActivityIcon } from './SubagentActivityIcon'
import { useActivityMotion } from './useActivityMotion'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('shares the same three-dot geometry at list and summary sizes and marks stale activity', () => {
  const view = render(<SubagentActivityIcon />)
  const svg = view.container.querySelector('svg')!
  expect(svg.getAttribute('width')).toBe('16')
  expect(svg.querySelectorAll('circle')).toHaveLength(3)
  expect(svg.getAttribute('aria-hidden')).toBe('true')
  view.rerender(<SubagentActivityIcon size={12} stale />)
  expect(svg.getAttribute('width')).toBe('12')
  expect(svg.getAttribute('data-stale')).toBe('true')
})
it('pauses on native presentation or document hiding, and cleans up without polling', () => {
  let event!: (value: any) => void, hidden = false
  const previous = window.desktop, off = vi.fn()
  window.desktop = { onEvent: (listener: (value: any) => void) => { event = listener; return off } } as any
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  function View() { useActivityMotion(); return <SubagentActivityIcon /> }
  const view = render(<View />)
  expect(document.documentElement.dataset.activityPaused).toBe('false')
  act(() => event({ type: 'desktop_presentation', paused: true }))
  expect(document.documentElement.dataset.activityPaused).toBe('true')
  hidden = true
  act(() => event({ type: 'desktop_presentation', paused: false }))
  expect(document.documentElement.dataset.activityPaused).toBe('true')
  hidden = false
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(document.documentElement.dataset.activityPaused).toBe('false')
  view.unmount()
  expect(off).toHaveBeenCalledOnce()
  expect(document.documentElement.dataset.activityPaused).toBeUndefined()
  window.desktop = previous
})
