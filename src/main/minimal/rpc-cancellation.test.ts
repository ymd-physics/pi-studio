import { expect, it, vi } from 'vitest'

// Load the same unbundled bridge used by the child process, without importing
// the installed SDK or any of the user's runtime/configuration.
const { bindCancellationFence } = await import(new URL('../../../resources/desktop-rpc.mjs', import.meta.url).href)
const gate = () => {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}
function fixture() {
  const waits = new Map<string, ReturnType<typeof gate>>()
  let active = false, cancelled = false
  const queue: string[] = [], requests: string[] = []
  const session: any = {
    abort: vi.fn(async () => { if (active) cancelled = true }),
    clearQueue: vi.fn(() => ({ steering: queue.splice(0), followUp: [] })),
    prompt: vi.fn(async (text: string, options: any) => {
      await waits.get(text)?.ready
      active = true; cancelled = false
      options?.preflightResult?.('started')
      if (!cancelled) requests.push(text)
      active = false
    }),
    steer: vi.fn(async (text: string) => { await waits.get(text)?.ready; queue.push(text); return 'queued' }),
    followUp: vi.fn(async (text: string) => { await waits.get(text)?.ready; queue.push(text); return 'queued' }),
  }
  const native = { ...session }
  bindCancellationFence(session)
  return { session, native, waits, queue, requests }
}

it('cancels a late prompt before provider admission and permits explicit next-generation input', async () => {
  const f = fixture(), wait = gate(), accepted = vi.fn()
  f.waits.set('old', wait)
  const pending = f.session.prompt('old', { source: 'rpc', preflightResult: accepted })
  await Promise.resolve()
  f.session.clearQueue(); await f.session.abort()
  wait.release(); await pending
  expect(f.requests).toEqual([])
  expect(accepted).toHaveBeenCalledExactlyOnceWith('started')
  await f.session.prompt('new')
  expect(f.requests).toEqual(['new'])
})

it.each(['steer', 'followUp'])('discards a late %s after stop without discarding newer queued input', async method => {
  const f = fixture(), wait = gate()
  f.waits.set('old', wait)
  const old = f.session[method]('old')
  await Promise.resolve()
  f.session.clearQueue(); await f.session.abort()
  const next = f.session[method]('new')
  wait.release()
  await Promise.all([old, next])
  expect(f.queue).toEqual(['new'])
})

it('does not cancel a new prompt while draining an older cancelled preflight', async () => {
  const f = fixture(), wait = gate()
  f.waits.set('old', wait)
  const old = f.session.prompt('old')
  await Promise.resolve()
  f.session.clearQueue(); await f.session.abort()
  const next = f.session.prompt('new')
  wait.release()
  await Promise.all([old, next])
  expect(f.requests).toEqual(['new'])
})

it('keeps ordinary steering available after recalling queues during an accepted model run', async () => {
  const f = fixture(), started = gate(), finished = gate()
  f.native.prompt.mockImplementationOnce(async (_text: string, options: any) => {
    options.preflightResult('started'); started.release(); await finished.ready
  })
  const run = f.session.prompt('active')
  await started.ready
  try {
    f.session.clearQueue()
    const steer = f.session.steer('adjust now')
    await vi.waitFor(() => expect(f.native.steer).toHaveBeenCalledWith('adjust now'))
    await steer
    expect(f.queue).toEqual(['adjust now'])
  } finally { finished.release(); await run }
})

it('acknowledges a prompt cancelled again while waiting for old preflight cleanup without submitting it', async () => {
  const f = fixture(), wait = gate(), accepted = vi.fn()
  f.waits.set('old', wait)
  const old = f.session.prompt('old')
  await Promise.resolve()
  f.session.clearQueue(); await f.session.abort()
  const next = f.session.prompt('new', { preflightResult: accepted })
  await f.session.abort()
  wait.release()
  await Promise.all([old, next])
  expect(accepted).toHaveBeenCalledExactlyOnceWith('handled')
  expect(f.native.prompt).toHaveBeenCalledTimes(1)
  expect(f.requests).toEqual([])
  await f.session.prompt('explicit third')
  expect(f.requests).toEqual(['explicit third'])
})

it('preserves normal return values, options, queue recall and independent session ownership', async () => {
  const a = fixture(), b = fixture(), accepted = vi.fn(), images = [{ type: 'image' }]
  await a.session.prompt('normal', { source: 'rpc', images, preflightResult: accepted })
  expect(accepted).toHaveBeenCalledExactlyOnceWith('started')
  expect(a.native.prompt.mock.calls[0][1]).toMatchObject({ source: 'rpc', images })
  expect(await a.session.steer('first')).toBe('queued')
  expect(await a.session.followUp('second')).toBe('queued')
  expect(a.session.clearQueue()).toEqual({ steering: ['first', 'second'], followUp: [] })
  const wait = gate(); b.waits.set('other', wait)
  const other = b.session.prompt('other')
  await a.session.abort(); wait.release(); await other
  expect(b.requests).toEqual(['other'])
})

it('treats a cancelled preflight rejection as cancellation, not as a fresh operation failure', async () => {
  const f = fixture(), wait = gate(), accepted = vi.fn()
  f.native.prompt.mockImplementationOnce(async () => { await wait.ready; throw new Error('Offline credential check') })
  const old = f.session.prompt('old auth', { preflightResult: accepted })
  await Promise.resolve()
  await f.session.abort()
  wait.release()
  await expect(old).resolves.toBeUndefined()
  expect(accepted).toHaveBeenCalledExactlyOnceWith('handled')
  await f.session.prompt('explicit next')
  expect(f.requests).toEqual(['explicit next'])
})

it('does not turn a handled input or a rejected prompt into model work', async () => {
  const f = fixture()
  // Binding applies to a fresh session; mock native behavior before installing.
  const handled: any = {
    ...f.native,
    prompt: vi.fn(async (_text, options) => { options.preflightResult('handled') }),
    steer: vi.fn(async () => 'handled'), followUp: vi.fn(async () => 'handled'),
  }
  bindCancellationFence(handled)
  const accepted = vi.fn()
  await handled.prompt('/extension', { preflightResult: accepted })
  expect(accepted).toHaveBeenCalledExactlyOnceWith('handled')
  expect(await handled.steer('consumed')).toBe('handled')
  expect(handled.clearQueue()).toEqual({ steering: [], followUp: [] })
  const error = new Error('Preflight rejected')
  f.native.prompt.mockRejectedValueOnce(error)
  await expect(f.session.prompt('invalid')).rejects.toBe(error)
})
