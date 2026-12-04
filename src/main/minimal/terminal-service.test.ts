import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { TerminalService } from './terminal-service'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}
async function fixture(handshakeTimeout = 4000) {
  const home = await mkdtemp(join(tmpdir(), 'terminal-service-'))
  const records: any[] = [], writes: string[] = []
  let event!: (value: any) => void, exited!: (value: any) => void, data!: (value: string) => void, fail!: () => void
  const process = { pid: 1234, write: (s: string) => writes.push(s), resize: vi.fn(), pause: vi.fn(), resume: vi.fn(), close: vi.fn(async () => {}) }
  const channel = { path: '/tmp/test', token: 'a'.repeat(48), expectPid: vi.fn(), close: vi.fn(async () => {}) }
  const service = new TerminalService(record => records.push(record), () => [{ path: home, name: 'workspace' }], { HOME: home }, 'test', '/fake', {
    channel: async (handler, failed) => { event = handler; fail = failed; return channel },
    prepare: async () => ({ file: '/bin/zsh', args: ['-f'], env: {}, integrated: true, cleanup: async () => {} }),
    process: options => { exited = options.onExit; data = options.onData; return process }, handshakeTimeout,
  })
  const create = async () => { const info = await service.create(home); event({ type: 'init', context: 'start', generation: 1, cwd: home, environment: {} }); return info.id }
  return { home, records, writes, process, channel, service, create, event: (value: any) => event(value), exited: (value: any) => exited(value), data: (value: string) => data(value), fail: () => fail(), cleanup: async () => { await service.shutdown(); await rm(home, { recursive: true, force: true }) } }
}
it('authorizes canonical workspaces, bounds sessions and names, routes output and cleans up', async () => {
  const f = await fixture()
  try {
    await expect(f.service.create('/')).rejects.toThrow()
    await expect(f.service.create(f.home, 0, 1)).rejects.toThrow()
    const id = await f.create()
    expect(() => f.service.rename(id, 'x'.repeat(81))).toThrow()
    f.service.rename(id, 'work'); expect(f.service.list()[0].name).toBe('work')
    f.data('hello'); await new Promise(r => setTimeout(r, 10))
    expect(f.records.some(r => r.type === 'desktop_terminal_output')).toBe(false)
    f.service.attach(id); await new Promise(r => setTimeout(r, 10))
    const packet = f.records.find(r => r.type === 'desktop_terminal_output')
    expect(packet.data).toBe('hello'); f.service.acknowledge(id, packet.sequence)
    f.service.write(id, 'native input\r'); f.service.write(id, '\x1b[1;2R')
    expect(f.writes).toEqual(['native input\r', '\x1b[1;2R'])
    for (let i = 1; i < 8; i++) await f.create()
    await expect(f.service.create(f.home)).rejects.toThrow('limit')
    await f.service.removeWorkspace(f.home); expect(f.service.list()).toEqual([])
    await f.service.close(id)
  } finally { await f.cleanup() }
})
it('updates environments only from the live shell prompt and removes deactivated names', async () => {
  const f = await fixture()
  try {
    await f.create()
    f.event({ type: 'init', context: 'start', generation: 2, cwd: f.home, environment: { conda: 'research', venv: 'analysis' } })
    expect(f.service.list()[0].environment).toEqual({ conda: 'research', venv: 'analysis' })
    f.event({ type: 'running', generation: 2 })
    expect(f.service.list()[0].environment).toEqual({ conda: 'research', venv: 'analysis' })
    f.event({ type: 'init', context: 'start', generation: 3, cwd: f.home, environment: {} })
    expect(f.service.list()[0].environment).toEqual({})
    expect(f.records.filter(r => r.type === 'desktop_terminal_sessions').at(-1).terminals[0].environment).toEqual({})
  } finally { await f.cleanup() }
})
it('routes native input unchanged at prompts, continuations and foreground programs without publishing it', async () => {
  const f = await fixture()
  try {
    const id = await f.create()
    for (const [event, input] of [
      [undefined, 'unsubmitted'],
      [{ type: 'finish', context: 'start', generation: 1 }, '\r'],
      [{ type: 'running', generation: 1 }, 'private-password\r'],
      [{ type: 'init', context: 'cont', generation: 2, cwd: f.home }, '\x03'],
    ] as const) {
      if (event) f.event(event)
      f.service.write(id, input)
    }
    expect(f.writes).toEqual(['unsubmitted', '\r', 'private-password\r', '\x03'])
    expect(JSON.stringify(f.records)).not.toContain('private-password')
    expect(f.service.list()[0]).not.toHaveProperty('inputStyle')
    expect(f.service).not.toHaveProperty('submit')
    expect(f.service).not.toHaveProperty('complete')
    expect(f.service).not.toHaveProperty('setInputStyle')
    expect(() => f.service.write(id, '界'.repeat(21846))).toThrow('Invalid terminal input')
    await f.service.close(id)
    expect(() => f.service.write(id, 'late')).toThrow('unavailable')
  } finally { await f.cleanup() }
})
it('closes on a stale metadata generation instead of applying it to the live shell', async () => {
  const f = await fixture()
  try {
    await f.create()
    f.event({ type: 'init', context: 'start', generation: 1, cwd: '/stale' })
    expect(f.service.list()).toEqual([])
    expect(f.process.close).toHaveBeenCalledOnce()
  } finally { await f.cleanup() }
})
it('retries failed process cleanup during shutdown', async () => {
  const f = await fixture()
  try {
    const id = await f.create()
    f.process.close.mockRejectedValueOnce(new Error('inspection failed'))
    await expect(f.service.close(id)).rejects.toThrow('cleanup failed')
    expect(f.service.list()).toEqual([])
    await f.service.shutdown()
    expect(f.process.close).toHaveBeenCalledTimes(2)
  } finally { await f.cleanup() }
})
it('retains failed cleanup after natural exit for workspace removal', async () => {
  const f = await fixture()
  try {
    await f.create()
    f.process.close.mockRejectedValueOnce(new Error('inspection failed'))
    f.exited({ exitCode: 0 })
    await vi.waitFor(() => expect(f.records.some(r => r.type === 'desktop_terminal_error' && r.message === 'Terminal cleanup failed')).toBe(true))
    await f.service.removeWorkspace(f.home)
    expect(f.process.close).toHaveBeenCalledTimes(2)
  } finally { await f.cleanup() }
})
it('holds workspace removal across in-flight creation and unregister', async () => {
  const home = await mkdtemp(join(tmpdir(), 'terminal-removal-'))
  const entered = deferred<void>(), release = deferred<void>(), unregisterEntered = deferred<void>(), unregisterRelease = deferred<void>()
  const spawn = vi.fn(() => ({ pid: 123, write() {}, resize() {}, pause() {}, resume() {}, close: async () => {} }))
  const service = new TerminalService(() => {}, () => [{ path: home, name: 'home' }], { HOME: home }, '', '', {
    channel: async () => { entered.resolve(); await release.promise; throw new Error('fallback') }, process: spawn,
  })
  try {
    const creating = service.create(home), rejected = expect(creating).rejects.toThrow('Workspace is closing')
    await entered.promise
    const removal = service.removeWorkspace(home, async () => { unregisterEntered.resolve(); await unregisterRelease.promise })
    release.resolve(); await rejected; await unregisterEntered.promise
    await expect(service.create(home)).rejects.toThrow('Workspace is closing')
    expect(spawn).not.toHaveBeenCalled()
    unregisterRelease.resolve(); await removal
    await service.create(home)
    expect(spawn).toHaveBeenCalledOnce()
  } finally { release.resolve(); unregisterRelease.resolve(); await service.shutdown(); await rm(home, { recursive: true, force: true }) }
})
it('cleans a partially constructed session after shell preparation failure', async () => {
  const home = await mkdtemp(join(tmpdir(), 'terminal-failure-')), close = vi.fn(async () => {})
  const service = new TerminalService(() => {}, () => [{ path: home, name: 'home' }], { HOME: home, SHELL: '/definitely/not-a-shell' }, '', '', {
    channel: async () => ({ path: '/tmp/test', token: 'a', expectPid() {}, close }), prepare: async () => { throw new Error('preparation failed') },
  })
  try {
    await expect(service.create(home)).rejects.toThrow('shell unavailable')
    expect(close).toHaveBeenCalledOnce(); expect(service.list()).toEqual([])
  } finally { await service.shutdown(); await rm(home, { recursive: true, force: true }) }
})
it('keeps native input available on a missing handshake and ignores late metadata', async () => {
  const f = await fixture(10)
  try {
    const id = (await f.service.create(f.home)).id
    expect(f.service.list()[0].state).toBe('starting')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(f.service.list()[0]).toMatchObject({ state: 'ready', reason: 'Shell integration unavailable' })
    const originalCwd = f.service.list()[0].cwd
    f.event({ type: 'init', context: 'start', generation: 1, cwd: '/late' })
    expect(f.service.list()[0].cwd).toBe(originalCwd)
    f.service.write(id, 'echo native\r')
    expect(f.writes).toEqual(['echo native\r'])
  } finally { await f.cleanup() }
})
it('falls back visibly to an ordinary shell when metadata setup fails', async () => {
  const home = await mkdtemp(join(tmpdir(), 'terminal-fallback-')), write = vi.fn()
  const spawn = vi.fn((_options: any) => ({ pid: 12, write, resize() {}, pause() {}, resume() {}, close: async () => {} }))
  const service = new TerminalService(() => {}, () => [{ path: home, name: 'home' }], { HOME: home, SHELL: '/bin/zsh' }, '', '', {
    channel: async () => { throw new Error('socket unavailable') }, process: spawn,
  })
  try {
    const info = await service.create(home)
    expect(info).toMatchObject({ state: 'ready', reason: 'Shell integration unavailable' })
    expect(spawn.mock.calls[0][0]).toMatchObject({ file: '/bin/zsh', args: ['-l', '-i'], env: { HOME: home } })
    service.write(info.id, 'echo native\r')
    expect(write).toHaveBeenCalledWith('echo native\r')
  } finally { await service.shutdown(); await rm(home, { recursive: true, force: true }) }
})
it('tears down on authenticated metadata-channel failure', async () => {
  const f = await fixture()
  try {
    await f.create(); f.fail()
    expect(f.service.list()).toEqual([])
    expect(f.process.close).toHaveBeenCalledOnce()
  } finally { await f.cleanup() }
})
it('retains output across natural exit and late attach until cumulative acknowledgement', async () => {
  const f = await fixture()
  try {
    const id = await f.create()
    f.data('last output'); f.exited({ exitCode: 0 })
    expect(f.service.list()).toEqual([])
    f.service.attach(id); await new Promise(resolve => setTimeout(resolve, 10))
    const packet = f.records.find(r => r.type === 'desktop_terminal_output')
    expect(packet.data).toBe('last output')
    f.service.acknowledge(id, packet.sequence)
    expect(() => f.service.attach(id)).toThrow()
  } finally { await f.cleanup() }
})
