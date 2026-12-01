// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BubbleSession, BubbleState } from '../../../../packages/shared/bubble'
import { Bubble } from './Bubble'

vi.mock('react-dom/client', () => ({ createRoot: () => ({ render() {} }) }))
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })
const request = (id: string) => ({ id, method: 'confirm', title: `Allow ${id}?`, message: 'Fixture only', options: [] })
const session = (handle: string, status: BubbleSession['status'] = 'active'): BubbleSession => ({ handle, epoch: 7, status, name: `Session ${handle}`, workspace: 'Workspace with a long display name' })

function setup(initial: BubbleState) {
  let state = initial, changed = () => {}
  window.bubble = {
    state: vi.fn(async () => state),
    changed: listener => { changed = listener; return () => {} },
    position: () => () => {}, dismissed: () => () => {}, hit: vi.fn(async () => {}),
    drag: vi.fn(async () => {}), restore: vi.fn(async () => {}), answer: vi.fn(async () => {}),
    layout: vi.fn(async () => ({ x: 16, y: 16, panelX: 16, panelY: 16, width: 316, height: 316 })),
  }
  return async (next: BubbleState) => { await act(async () => { state = next; changed() }) }
}

it('counts waiting sessions exclusively and keeps row identity and ordering across requests', async () => {
  const ready = session('ready'), busy = session('busy', 'working'), waiting = { ...session('permission', 'working'), request: request('one') }
  const state: BubbleState = { language: 'en', sessions: [ready, busy, waiting] }
  const publish = setup(state)
  const view = render(<Bubble />)
  const orb = screen.getByRole('button', { name: /^Session activity/ })
  await waitFor(() => expect(orb.getAttribute('aria-label')).toBe('Session activity · 1 ready session · 1 running session · 1 session waiting for your response'))
  expect(view.container.querySelector('.orb-summary')?.textContent).toBe('Ready 1 · Running 1 · Waiting 1')
  expect(view.container.querySelector('.permission-badge')?.textContent).toBe('1')
  fireEvent.click(orb)
  await screen.findByText('Session permission')
  const rows = [...view.container.querySelectorAll('.row')]
  expect(rows.map(r => r.getAttribute('data-session-handle'))).toEqual(['ready', 'busy', 'permission'])
  expect(rows[0].querySelector('.session-name')?.textContent).toBe('Session ready')
  expect(rows[0].querySelector('.session-workspace')?.textContent).toBe(ready.workspace)
  // Do not create native tooltips over a focused macOS panel.
  expect(rows[0].querySelector('.identity')?.hasAttribute('title')).toBe(false)
  expect(orb.hasAttribute('title')).toBe(false)
  expect(rows[2].getAttribute('data-status')).toBe('waiting')
  // Same session, next pending request: keep the count at one and the row stable.
  await publish({ ...state, sessions: [ready, busy, { ...waiting, request: request('two') }] })
  expect(view.container.querySelector('.permission-badge')?.textContent).toBe('1')
  expect(view.container.querySelectorAll('.row')[2]).toBe(rows[2])
  expect(screen.getByText('Allow two?')).toBeTruthy()
  await publish({ ...state, sessions: [ready, busy, { ...waiting, request: undefined }] })
  expect(view.container.querySelector('.permission-badge')).toBeNull()
  expect(orb.getAttribute('aria-label')).toBe('Session activity · 1 ready session · 2 running sessions')
  expect(view.container.querySelectorAll('.row')[2]).toBe(rows[2])
  fireEvent.keyDown(orb, { key: 'Escape' })
  expect(view.container.querySelector('.orb-summary')?.textContent).toBe('Ready 1 · Running 2')
})

it('routes a permission answer once with the native identity and keeps a failed request available', async () => {
  setup({ language: 'en', sessions: [{ ...session('permission', 'working'), request: request('one') }] })
  const answer = vi.mocked(window.bubble.answer)
  let finish!: () => void
  answer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const view = render(<Bubble />)
  await waitFor(() => expect(view.container.querySelector('.permission-badge')).not.toBeNull())
  fireEvent.click(screen.getByRole('button', { name: /^Session activity/ }))
  const confirm = await screen.findByRole('button', { name: 'Confirm' })
  fireEvent.click(confirm); fireEvent.click(confirm)
  expect(answer).toHaveBeenCalledTimes(1)
  expect(answer).toHaveBeenCalledWith({ handle: 'permission', epoch: 7, id: 'one', choice: 'confirm' })
  await act(async () => finish())
  answer.mockRejectedValueOnce(new Error('Expired request'))
  fireEvent.click(confirm)
  expect((await screen.findByRole('alert')).textContent).toContain('Expired request')
  expect(view.container.querySelector('.permission-badge')?.textContent).toBe('1')
  expect((confirm as HTMLButtonElement).disabled).toBe(false)
})

it('uses localized summaries without native titles or hover expansion, hides zero badges and cleans up closed sessions', async () => {
  const pending = { ...session('waiting', 'working'), request: request('one') }
  const publish = setup({ language: 'zh-CN', sessions: [pending, { ...pending, handle: 'second' }] })
  const view = render(<Bubble />)
  const orb = await screen.findByRole('button', { name: /^会话动态/ })
  await waitFor(() => expect(orb.getAttribute('aria-label')).toBe('会话动态 · 有 2 个会话等你回复'))
  expect(view.container.querySelector('.orb-summary')?.textContent).toBe('待确认 2')
  expect(view.container.querySelector('.permission-badge')?.textContent).toBe('2')
  fireEvent.mouseOver(orb)
  expect(view.container.querySelector('aside')).toBeNull()
  await publish({ language: 'zh-CN', sessions: [] })
  expect(view.container.querySelector('.orb-summary')?.textContent).toBe('暂无活跃会话')
  expect(view.container.querySelector('.permission-badge')).toBeNull()
  expect(view.container.querySelectorAll('.ring > g')).toHaveLength(0)
  fireEvent.click(orb)
  await screen.findByText('暂无活跃会话')
})
