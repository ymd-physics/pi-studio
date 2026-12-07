// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkingStatus } from './WorkingStatus'
import { TokenSpeedTracker } from './token-speed'
import { LanguageContext } from './language'
let now = 0, width = 400
const observers = new Set<() => void>()
beforeEach(() => {
  now = 0; width = 400; vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, this.classList.contains('working-label') ? 140 : this.classList.contains('working-speed') ? 72 : width, 16)
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) { observers.add(callback) }
    observe() {}
    disconnect() { observers.delete(this.callback) }
  })
})
afterEach(() => { cleanup(); observers.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const advance = (ms: number) => act(() => { now += ms; vi.advanceTimersByTime(ms) })
const active = { started: 0, phase: 'Working' }
function meter() { const value = new TokenSpeedTracker(); value.add('abcd', 0); value.add('x'.repeat(40), 500); return value }
it('samples at 500ms with compact separators, integer speed and no tooltip or ellipsis', () => {
  const value = meter()
  const view = render(<WorkingStatus active={active} speed={value.snapshot()} />)
  expect(screen.queryByText('tok/s')).toBeNull()
  advance(500)
  expect(screen.getByText('20')).toBeTruthy()
  expect(screen.getByText('tok/s')).toBeTruthy()
  expect(view.container.querySelector('[title]')).toBeNull()
  expect(view.container.querySelector('.working-label')?.textContent).toBe('Working·0s')
  expect(view.container.textContent).not.toContain('…')
  expect(view.container.querySelectorAll('.working-separator')).toHaveLength(2)
  value.add('x'.repeat(400), 1000)
  view.rerender(<WorkingStatus active={active} speed={value.snapshot()} />)
  expect(screen.getByText('20')).toBeTruthy() // incoming deltas do not repaint the number immediately
  advance(500)
  expect(screen.getByText('110')).toBeTruthy()
  view.rerender(<WorkingStatus active={active} />)
  expect(screen.queryByText('tok/s')).toBeNull()
  expect(view.container.querySelectorAll('.working-separator')).toHaveLength(1)
})
it('shows a rounded first measurable short burst before the next half-second display tick', () => {
  const view = render(<WorkingStatus active={active} />)
  const value = new TokenSpeedTracker(); value.add('abcd', 0); value.add('x'.repeat(40), 150)
  advance(150)
  view.rerender(<WorkingStatus active={active} speed={value.snapshot()} />)
  expect(screen.getByText('67')).toBeTruthy()
  expect(screen.getByText('tok/s')).toBeTruthy()
  expect(vi.getTimerCount()).toBe(1)
})
it('hides and restores the entire speed group, including its dot, using actual intrinsic widths', () => {
  const view = render(<WorkingStatus active={active} speed={meter().snapshot()} />)
  advance(500)
  const row = screen.getByRole('status')
  expect(row.dataset.speedHidden).toBe('false')
  act(() => { width = 220; observers.forEach(callback => callback()) })
  expect(row.dataset.speedHidden).toBe('false')
  act(() => { width = 200; observers.forEach(callback => callback()) })
  expect(row.dataset.speedHidden).toBe('true')
  const group = view.container.querySelector('.working-speed')!
  expect(group.getAttribute('aria-hidden')).toBe('true')
  expect(group.querySelector('.working-separator')).toBeTruthy()
  expect(view.container.querySelector('.working-label')?.textContent).toBe('Working·0s')
  act(() => { width = 400; observers.forEach(callback => callback()) })
  expect(row.dataset.speedHidden).toBe('false')
  expect(group.getAttribute('aria-hidden')).toBe('false')
})
it('localizes the unit but keeps compact time and hides stalled, retrying or blocked speed', () => {
  const renderStatus = (showSpeed = true, phase = 'Working') => <LanguageContext.Provider value="zh-CN"><WorkingStatus active={{ ...active, phase }} speed={meter().snapshot()} showSpeed={showSpeed} /></LanguageContext.Provider>
  const view = render(renderStatus())
  advance(500)
  expect(view.container.querySelector('.working-label')?.textContent).toBe('工作中·0s')
  expect(screen.getByText('词元/秒')).toBeTruthy()
  expect(screen.queryByText('tok/s')).toBeNull()
  view.rerender(renderStatus(false)); expect(screen.queryByText('词元/秒')).toBeNull()
  view.rerender(renderStatus(true, 'Retrying')); expect(screen.queryByText('词元/秒')).toBeNull()
  view.rerender(renderStatus())
  advance(2000)
  expect(screen.queryByText('词元/秒')).toBeNull()
})
it('does not display a valid fractional measurement rounded down to zero', () => {
  const value = new TokenSpeedTracker(); value.add('x', 0); value.add('x', 1000)
  render(<WorkingStatus active={active} speed={value.snapshot()} />)
  advance(1000)
  expect(screen.queryByText('tok/s')).toBeNull()
  expect(screen.queryByText('0')).toBeNull()
})
it('suspends the clock in hidden sessions/documents and cleans up on unmount', () => {
  const view = render(<WorkingStatus active={active} speed={meter().snapshot()} />)
  expect(vi.getTimerCount()).toBe(1)
  view.rerender(<WorkingStatus active={active} speed={meter().snapshot()} foreground={false} />)
  expect(vi.getTimerCount()).toBe(0)
  view.rerender(<WorkingStatus active={active} speed={meter().snapshot()} />)
  act(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')) })
  expect(vi.getTimerCount()).toBe(0)
  advance(5000)
  act(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')) })
  expect(screen.queryByText('tok/s')).toBeNull()
  expect(vi.getTimerCount()).toBe(1)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
  expect(observers.size).toBe(0)
})
