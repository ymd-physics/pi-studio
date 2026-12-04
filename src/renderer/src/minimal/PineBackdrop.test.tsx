// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PineBackdrop } from './PineBackdrop'

const callbacks: (() => void)[] = []
const disconnect = vi.fn()
function fixture(reading = true) {
  document.body.innerHTML = `<div class="session-stack"><section class="session-view"><div class="chat-area">${reading ? '<div class="conversation"><div class="reading-column"></div></div>' : ''}</div></section></div>`
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { callbacks.push(callback) }
    observe() {}
    unobserve() {}
    disconnect = disconnect
  })
  let left = 450, right = 1230
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const bounds = this.classList.contains('reading-column') ? { left, right } : { left: 250, right: 1440 }
    return { ...bounds, x: bounds.left, width: bounds.right - bounds.left, top: 0, bottom: 1000, height: 1000, y: 0, toJSON() {} }
  })
  return { move: (l: number, r: number) => { left = l; right = r } }
}
afterEach(() => { cleanup(); document.body.innerHTML = ''; callbacks.length = 0; disconnect.mockClear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('anchors the paint to the real reading column and follows panel/window resizing without changing geometry', () => {
  const f = fixture()
  const view = render(<PineBackdrop surfaceKey="session" />)
  const paint = view.container.querySelector<HTMLElement>('.pine-backdrop')!
  expect(paint.getAttribute('aria-hidden')).toBe('true')
  expect(paint.style.getPropertyValue('--pine-read-left')).toBe('450px')
  expect(paint.style.getPropertyValue('--pine-read-right')).toBe('1230px')
  f.move(280, 1060)
  act(() => callbacks[0]())
  expect(paint.style.getPropertyValue('--pine-read-left')).toBe('280px')
  expect(paint.style.getPropertyValue('--pine-read-right')).toBe('1060px')
  view.unmount()
  expect(disconnect).toHaveBeenCalledTimes(1)
})
it('adopts a conversation mounted after an empty/loading view without watching nested text deltas', async () => {
  fixture(false)
  const view = render(<PineBackdrop surfaceKey="session" />)
  const paint = view.container.querySelector<HTMLElement>('.pine-backdrop')!
  expect(paint.style.getPropertyValue('--pine-read-left')).toBe('250px')
  await act(async () => { document.querySelector('.chat-area')!.innerHTML = '<div class="conversation"><div class="reading-column"><p>First reply</p></div></div>' })
  expect(paint.style.getPropertyValue('--pine-read-left')).toBe('450px')
  const reads = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  reads.mockClear()
  await act(async () => { document.querySelector('.reading-column p')!.textContent += ' streamed delta' })
  expect(reads).not.toHaveBeenCalled()
})
it('reconnects to the selected surface and cleans up the old observers', () => {
  const f = fixture()
  const view = render(<PineBackdrop surfaceKey="first" />)
  f.move(40, 720)
  view.rerender(<PineBackdrop surfaceKey="second" />)
  expect(disconnect).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector<HTMLElement>('.pine-backdrop')!.style.getPropertyValue('--pine-read-left')).toBe('40px')
})
