// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BubbleSession, BubbleState } from '../../../../packages/shared/bubble'
import { Bubble } from './Bubble'

vi.mock('react-dom/client', () => ({ createRoot: () => ({ render() {} }) }))
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1 })
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => document.body })
  for (const name of ['setPointerCapture', 'releasePointerCapture']) Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: vi.fn() })
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => false })
})
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const session = (handle: string, status: BubbleSession['status'] = 'active'): BubbleSession => ({ handle, epoch: 7, status, name: `Session ${handle}`, workspace: 'Workspace' })
function setup(initial: BubbleState) {
  let state = initial, changed = () => {}
  window.bubble = {
    state: vi.fn(async () => state), changed: listener => { changed = listener; return () => {} }, position: () => () => {}, hit: vi.fn(async () => {}),
    drag: vi.fn(async () => {}), restore: vi.fn(async () => {}), answer: vi.fn(async () => {}),
    layout: vi.fn(async () => ({ x: 400, y: 16, panelX: 96, panelY: 16, width: 296, height: 348, side: 'left' as const })),
  }
  return async (next: BubbleState) => { await act(async () => { state = next; changed() }) }
}
it('shows up to six exclusive native status groups and ignores retired bubble settings', async () => {
  localStorage.bubbleTheme = 'dark'; localStorage.bubbleSizeTier = 'Large'
  setup({ language: 'en', theme: { mode: 'pine' }, sessions: [session('ready'), session('run', 'working'), { ...session('child'), subagentActivity: { count: 5, stale: false } }, { ...session('request', 'working'), request: { id: 'q', method: 'confirm', title: 'Confirm', message: '', options: [] } }], terminals: [{ id: 'a', name: 'Shell a', workspace: 'A', state: 'ready' }, { id: 'b', name: 'Shell b', workspace: 'B', state: 'running' }] })
  const view = render(<Bubble />)
  await screen.findByRole('button', { name: 'Busy terminals · 1' })
  expect(view.container.querySelectorAll('.state-button')).toHaveLength(6)
  expect([...view.container.querySelectorAll('.state-count')].map(el => el.textContent)).toEqual(['1','1','1','1','1','1'])
  expect(document.documentElement.dataset.theme).toBe('pine')
  expect(view.container.querySelector('.orb,.ring,.settings')).toBeNull()
  expect(view.container.querySelectorAll('[data-kind="subagents"] circle')).toHaveLength(3)
  expect(view.container.querySelector('[data-kind="terminalRunning"] .terminal-progress-corner')).not.toBeNull()
  expect(view.container.querySelector('[data-kind="terminal"] .terminal-progress-corner')).toBeNull()
})
it('opens on hover without another native layout and keeps the panel across the hover bridge', async () => {
  setup({ language: 'en', sessions: [session('ready'), session('busy', 'working')] })
  const view = render(<Bubble />)
  const button = await screen.findByRole('button', { name: 'Working · 1' })
  await waitFor(() => expect(view.container.querySelector('.activity-rail')?.getAttribute('style')).toContain('visible'))
  const calls = vi.mocked(window.bubble.layout).mock.calls.length
  fireEvent.mouseEnter(button)
  await screen.findByText('Session busy')
  fireEvent.mouseMove(document, { clientX: 1, clientY: 1 })
  fireEvent.mouseEnter(view.container.querySelector('.hover-bridge')!)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 185)) })
  expect(view.container.querySelector('.activity-panel')).not.toBeNull()
  fireEvent.mouseMove(document, { clientX: 1, clientY: 1 })
  await waitFor(() => expect(view.container.querySelector('.activity-panel')).toBeNull())
  expect(window.bubble.layout).toHaveBeenCalledTimes(calls)
})
it('does not reopen from stale pointer coordinates after leaving the native window', async () => {
  setup({ language: 'en', sessions: [session('ready')] })
  const view = render(<Bubble />)
  const button = await screen.findByRole('button', { name: 'Ready · 1' })
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => button })
  fireEvent.mouseMove(document, { clientX: 400, clientY: 50 })
  await screen.findByText('Session ready')
  fireEvent.mouseLeave(document.documentElement)
  await waitFor(() => expect(view.container.querySelector('.activity-panel')).toBeNull())
  expect(window.bubble.hit).toHaveBeenLastCalledWith(false)
})
it('refreshes live terminals and follows Studio theme and language changes', async () => {
  const initial: BubbleState = { language: 'en', theme: { mode: 'light' }, sessions: [], terminals: [{ id: 'a', name: 'Shell', workspace: 'Project', state: 'ready' }] }
  const publish = setup(initial), view = render(<Bubble />)
  const normal = await screen.findByRole('button', { name: 'Normal terminals · 1' })
  fireEvent.mouseEnter(normal); await screen.findByText('Shell')
  expect(screen.getByText('Project')).toBeTruthy()
  await publish({ ...initial, language: 'zh-CN', theme: { mode: 'ocean' }, terminals: [{ ...initial.terminals![0], state: 'running' }] })
  await screen.findByRole('button', { name: '忙碌终端 · 1' })
  expect(document.documentElement.dataset.theme).toBe('ocean')
  expect(document.documentElement.classList.contains('dark')).toBe(true)
  expect(view.container.querySelector('[data-kind="terminal"]')).toBeNull()
  await publish({ ...initial, terminals: [] })
  expect(view.container.querySelectorAll('.state-button')).toHaveLength(0)
})
it('scales rail, details, hover bridge and native layout together when size changes', async () => {
  const initial: BubbleState = { language: 'en', size: 'small', sessions: [session('ready')] }
  const publish = setup(initial), view = render(<Bubble />)
  await screen.findByRole('button', { name: 'Ready · 1' })
  for (const [size, scale, height] of [['small', 1, 98], ['standard', 1.25, 123], ['medium', 1.5, 147]] as const) {
    await publish({ ...initial, size })
    await waitFor(() => expect(window.bubble.layout).toHaveBeenLastCalledWith(height))
    expect((view.container.querySelector('.activity-rail') as HTMLElement).style.transform).toBe(`scale(${scale})`)
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Ready · 1' }))
    const panel = view.container.querySelector('.activity-panel') as HTMLElement
    expect(panel.style.transform).toBe(`scale(${scale})`)
    expect(Number.parseFloat(panel.style.width) * scale).toBeCloseTo(296)
    const bridge = view.container.querySelector('.hover-bridge') as HTMLElement
    expect(bridge.style.width).toBe(`${8 * scale}px`)
    expect(bridge.style.height).toBe(`${40 * scale}px`)
  }
})
it('answers confirmation and permission choices directly using the current native request identity', async () => {
  const pending = (id: string, method = 'confirm', epoch = 7): BubbleState => ({ language: 'en', sessions: [{ ...session('permission'), epoch, request: { id, method, title: 'Allow command?', message: 'echo fixture', options: ['Allow once', 'Always allow', 'Deny'] } }] })
  const publish = setup(pending('first'))
  render(<Bubble />)
  fireEvent.mouseEnter(await screen.findByRole('button', { name: 'Waiting for your response · 1' }))
  expect(await screen.findByText('Allow command?')).toBeTruthy()
  expect(screen.getByText('echo fixture')).toBeTruthy()
  const confirm = screen.getByRole('button', { name: 'Confirm' })
  fireEvent.click(confirm); fireEvent.click(confirm)
  await waitFor(() => expect(window.bubble.answer).toHaveBeenCalledTimes(1))
  expect(window.bubble.answer).toHaveBeenLastCalledWith({ handle: 'permission', epoch: 7, id: 'first', choice: 'confirm' })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  expect(window.bubble.restore).not.toHaveBeenCalled()
  await publish(pending('second'))
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(window.bubble.answer).toHaveBeenLastCalledWith({ handle: 'permission', epoch: 7, id: 'second', choice: 'cancel' }))
  // A replacement request on the same session must not inherit the old sending lock.
  await publish(pending('third', 'select', 8))
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }))
  await waitFor(() => expect(window.bubble.answer).toHaveBeenLastCalledWith({ handle: 'permission', epoch: 8, id: 'third', choice: 0 }))
})
it('keeps failed permission responses visible for retry and routes text input to the correct Studio session', async () => {
  const initial: BubbleState = { language: 'en', sessions: [{ ...session('permission'), request: { id: 'q', method: 'confirm', title: 'Permission', message: '', options: [] } }] }
  const publish = setup(initial)
  vi.mocked(window.bubble.answer).mockRejectedValueOnce(new Error('Write failed'))
  render(<Bubble />)
  fireEvent.mouseEnter(await screen.findByRole('button', { name: 'Waiting for your response · 1' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Write failed')
  const confirm = screen.getByRole('button', { name: 'Confirm' })
  expect(confirm.hasAttribute('disabled')).toBe(false)
  fireEvent.click(confirm)
  await waitFor(() => expect(window.bubble.answer).toHaveBeenCalledTimes(2))
  await publish({ ...initial, sessions: [{ ...initial.sessions[0], request: { ...initial.sessions[0].request!, id: 'input', method: 'input' } }] })
  expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Review in Studio' }))
  await waitFor(() => expect(window.bubble.restore).toHaveBeenCalledWith('permission'))
})
it('follows the same automatic day/night theme resolution as Studio', async () => {
  let changed = () => {}
  const media = { matches: false, addEventListener: (_type: string, listener: () => void) => { changed = listener }, removeEventListener: vi.fn() }
  vi.stubGlobal('matchMedia', () => media)
  setup({ language: 'en', theme: { mode: 'system', day: 'pine', night: 'ocean' }, sessions: [session('ready')] })
  render(<Bubble />)
  await screen.findByRole('button', { name: 'Ready · 1' })
  expect(document.documentElement.dataset.theme).toBe('pine')
  await act(async () => { media.matches = true; changed() })
  expect(document.documentElement.dataset.theme).toBe('ocean')
  expect(document.documentElement.classList.contains('dark')).toBe(true)
})
it('only starts dragging after holding the handle, never from a status button', async () => {
  setup({ language: 'en', sessions: [session('ready')] })
  render(<Bubble />)
  const ready = await screen.findByRole('button', { name: 'Ready · 1' })
  const handle = screen.getByRole('button', { name: 'Hold to drag status window' })
  vi.useFakeTimers()
  fireEvent.pointerDown(ready, { button: 0, screenX: 50, screenY: 60 })
  await act(async () => { vi.advanceTimersByTime(200) })
  expect(window.bubble.drag).not.toHaveBeenCalled()
  fireEvent.pointerDown(handle, { button: 0, screenX: 50, screenY: 60 })
  fireEvent.pointerUp(handle, { screenX: 50, screenY: 60 })
  await act(async () => { vi.advanceTimersByTime(200) })
  expect(window.bubble.drag).not.toHaveBeenCalled()
  fireEvent.pointerDown(handle, { button: 0, screenX: 50, screenY: 60 })
  await act(async () => { vi.advanceTimersByTime(200) })
  fireEvent.pointerMove(handle, { screenX: 90, screenY: 110 })
  fireEvent.pointerUp(handle, { screenX: 90, screenY: 110 })
  expect(window.bubble.drag).toHaveBeenCalledWith('start', { x: 50, y: 60 })
  expect(window.bubble.drag).toHaveBeenCalledWith('move', { x: 90, y: 110 })
  expect(window.bubble.drag).toHaveBeenCalledWith('end', { x: 90, y: 110 })
  fireEvent.click(screen.getByRole('button', { name: 'Return to Studio' }))
  expect(window.bubble.restore).toHaveBeenCalledTimes(1)
})
