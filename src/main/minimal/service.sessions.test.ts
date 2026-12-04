import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const native = vi.hoisted(() => ({ processes: [] as any[], next: 0 }))
vi.mock('./rpc', () => ({
  PiProcess: class {
    stop = vi.fn(async () => {})
    send = vi.fn(async () => {})
    request = vi.fn(async (type: string) => {
      if (type === 'get_state') return { sessionFile: this.path }
      if (type === 'prompt') return { disposition: 'started' }
      if (type === 'fork' || type === 'clone') this.path += '-fork'
      return { messages: [], commands: [], models: [], levels: [] }
    })
    constructor(
      _: unknown,
      public workspace: string,
      public path: string,
      public emit: (r: any) => void,
    ) {
      native.processes.push(this)
    }
  },
}))
import { DesktopService } from './service'
const dirs: string[] = []
afterEach(async () => {
  native.processes.length = 0
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})
async function fixture(demand?: (needed: boolean) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'pi-pool-'))
  dirs.push(dir)
  const events: any[] = [],
    trash = vi.fn(async () => {})
  const service = new DesktopService(dir, (r) => events.push(r), trash, demand)
  service.preferences.workspaces = [{ path: dir, name: 'test' }]
  ;(service as any).sdk = {
    SessionManager: {
      list: async () => [],
      create: () => ({ getSessionFile: () => join(dir, `session-${++native.next}`) }),
    },
  }
  return { service, dir, events, trash }
}
describe('DesktopService session pool', () => {
  it('publishes background child activity without changing execution busy or refreshing history', async () => {
    const { service, dir, events } = await fixture()
    const parent = await service.open(dir), other = await service.open(dir)
    const p = native.processes[0]
    const publish = (states: string[], error?: string) => p.emit({ type: 'extension_ui_request', method: 'setWidget', widgetKey: '__pi_desktop_subagents_v1__', widgetLines: [JSON.stringify({ availability: 'available', updatedAt: Date.now(), agents: states.map((state, i) => ({ id: String(i), name: String(i), state })), error })] })
    events.length = 0
    publish(['running', 'queued', 'waiting', 'complete', 'failed'])
    expect(service.runningSessions().find(s => s.handle === parent.handle)).toMatchObject({ status: 'active', subagentActivity: { count: 3, stale: false } })
    expect(service.bubbleState().sessions.find(s => s.handle === parent.handle)?.subagentActivity).toEqual({ count: 3, stale: false })
    expect((await service.snapshot(parent.handle)).state.isStreaming).toBe(false)
    expect(service.runningSessions().find(s => s.handle === other.handle)?.subagentActivity).toBeUndefined()
    expect(events.filter(e => e.type === 'desktop_session_activity')).toHaveLength(1)
    expect(events.filter(e => e.type === 'desktop_sessions_changed')).toHaveLength(0)
    publish(['queued', 'running', 'waiting']) // Same summary: no redundant sidebar/bubble update.
    expect(events.filter(e => e.type === 'desktop_session_activity')).toHaveLength(1)
    publish(['queued', 'running', 'waiting'], 'offline')
    expect(events.filter(e => e.type === 'desktop_session_activity')).toHaveLength(2)
    expect(service.bubbleState().sessions.find(s => s.handle === parent.handle)?.subagentActivity?.stale).toBe(true)
    publish(['complete', 'failed', 'stopped'])
    expect(service.runningSessions().find(s => s.handle === parent.handle)?.subagentActivity).toBeUndefined()
    expect(events.filter(e => e.type === 'desktop_session_activity')).toHaveLength(3)
    await service.closeSession(parent.handle)
    publish(['running']) // A closed writer cannot resurrect stale child activity.
    expect(service.bubbleState().sessions.find(s => s.handle === parent.handle)).toBeUndefined()
    await service.shutdown()
  })
  it('enforces five pins even for concurrent requests; unpinning frees a slot', async () => {
    const { service, dir } = await fixture()
    const paths = Array.from({length:6}, (_,i) => join(dir,String(i)))
    service.preferences.workspaces = paths.map(path => ({path,name:path}))
    const results = await Promise.allSettled(paths.map(path => service.pinWorkspace(path,true)))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(5)
    await service.pinWorkspace(paths[0],false); await service.pinWorkspace(paths[5],true)
    expect(service.preferences.workspaces.filter(w=>w.pinned).map(w=>w.path)).toEqual(paths.slice(1))
  })
  it('sorts sessions by actual conversation time and enforces five independent pins per workspace', async () => {
    const {service,dir} = await fixture(), other = join(dir,'other')
    service.preferences.workspaces.push({path:other,name:'other'})
    const paths = (w:string) => Array.from({length:7},(_,i)=>join(w,`${i}.jsonl`))
    ;(service as any).sdk.SessionManager.list = async (w:string) => paths(w).map((path,i)=>({id:String(i),path,modified:i === 0 ? 9000 : i*100, firstMessage:'',allMessagesText:i ? 'conversation' : '',messageCount:i ? 1 : 0}))
    const files = paths(dir)
    expect((await service.sessions(dir)).map(s=>s.path)).toEqual([...files].reverse())
    const view = await service.open(dir,files[1]); expect((await service.sessions(dir))[0].path).toBe(files[6])
    native.processes[0].emit({type:'agent_start'}); expect((await service.sessions(dir))[0].path).toBe(files[1])
    const attempts = await Promise.allSettled(files.slice(1).map(p=>service.pinSession(dir,p,true)))
    expect(attempts.filter(x=>x.status==='fulfilled')).toHaveLength(5)
    await service.pinSession(other,paths(other)[0],true)
    await expect(service.pinSession(other,files[0],true)).rejects.toThrow()
    expect((await service.sessions(dir)).slice(0,5).map(s=>s.path)).toEqual([1,5,4,3,2].map(i=>files[i]))
    await service.pinSession(dir,files[4],false); await service.pinSession(dir,files[6],true)
    native.processes[0].emit({type:'agent_settled'}); await service.closeSession(view.handle)
    await service.deleteSession(dir,files[1]); expect(service.preferences.workspaces[0].pinnedSessions).not.toContain(files[1])
  })
  it('searches titles and archived message bodies without opening sessions', async () => {
    const { service, dir } = await fixture()
    const list = vi.fn(async () => [{ id:'a', path:join(dir,'a'), modified:0, firstMessage:'hello', name:'Thesis', allMessagesText:'hello later CODE example' }])
    ;(service as any).sdk.SessionManager.list = list
    expect(await service.sessions(dir, 'code')).toMatchObject([{ id:'a', matchSnippet:'hello later CODE example' }])
    expect(await service.sessions(dir, 'thesis')).toHaveLength(1)
    expect(await service.sessions(dir, 'missing')).toEqual([])
    await expect(service.sessions(join(dir,'other'), 'code')).rejects.toThrow()
    expect(list).toHaveBeenCalledTimes(3)
    expect(native.processes).toHaveLength(0)
  })
  it('tracks supported models across hidden sessions, snapshots, errors and shutdown', async () => {
    const demand = vi.fn()
    const { service, dir } = await fixture(demand)
    const a = await service.open(dir), b = await service.open(dir)
    const codex = { provider: 'openai-codex', api: 'openai-codex-responses' }
    const other = { provider: 'other', api: 'other' }
    const p = native.processes[0], q = native.processes[1]
    p.request.mockImplementationOnce(async () => codex)
    await service.command('set_model', {}, a.handle)
    expect(demand.mock.calls).toEqual([[true]])
    q.request.mockImplementationOnce(async () => codex)
    await service.command('set_model', {}, b.handle)
    await service.closeSession(b.handle)
    expect(demand.mock.calls).toEqual([[true]])
    p.request.mockImplementation(async (type: string) => type === 'get_state'
      ? { sessionFile: p.path, model: other }
      : { messages: [], commands: [], models: [], levels: [] })
    await service.snapshot(a.handle)
    expect(demand.mock.calls).toEqual([[true], [false]])
    p.request.mockImplementationOnce(async () => codex)
    await service.command('set_model', {}, a.handle)
    p.emit({ type: 'desktop_error' })
    expect(demand.mock.calls).toEqual([[true], [false], [true], [false]])
    await service.shutdown()
  })
  it('pauses on reload and re-evaluates the replacement snapshot', async () => {
    const demand = vi.fn()
    const { service, dir } = await fixture(demand)
    const a = await service.open(dir)
    native.processes[0].request.mockImplementationOnce(async () => ({ provider: 'openai-codex', api: 'openai-codex-responses' }))
    await service.command('set_model', {}, a.handle)
    await service.reload(a.handle)
    expect(demand.mock.calls).toEqual([[true], [false]])
    await service.shutdown()
  })
  it('clears demand immediately on shutdown and workspace removal', async () => {
    for (const action of ['shutdown', 'remove'] as const) {
      const demand = vi.fn()
      const { service, dir } = await fixture(demand)
      const a = await service.open(dir)
      native.processes.at(-1).request.mockImplementationOnce(async () => ({ provider: 'openai-codex', api: 'openai-codex-responses' }))
      await service.command('set_model', {}, a.handle)
      if (action === 'shutdown') await service.shutdown()
      else await service.removeWorkspace(dir, true)
      expect(demand.mock.calls).toEqual([[true], [false]])
      await service.shutdown()
    }
  })
  it('does not broadcast sidebar refreshes for read-only stats and task queries', async () => {
    const { service, dir, events } = await fixture()
    const session = await service.open(dir)
    for (const working of [false, true]) {
      if (working) await service.command('prompt', { message: 'work' }, session.handle)
      events.length = 0
      await service.command('get_session_stats', {}, session.handle)
      await service.command('get_entries', {}, session.handle)
      expect(events.filter((event) => event.type === 'desktop_sessions_changed')).toHaveLength(0)
    }
    await service.shutdown()
  })
  it.each(['get_messages', 'get_tree', 'get_entries'])('resolves the default session before forwarding %s to paged history', async type => {
    const { service, dir } = await fixture()
    const background = await service.open(dir)
    await service.open(dir)
    const [first, selected] = native.processes
    for (const [process, generation] of [[first, 'background'], [selected, 'selected']] as const) {
      process.pagedHistory = true
      process.request.mockImplementation(async () => ({ generation, messages: [], tree: [{ entry: { id: generation, type: 'message' } }] }))
    }
    const result = await service.command(type)
    expect(result.generation).toBe('selected')
    if (type === 'get_entries') expect(result.entries).toEqual([{ id: 'selected', type: 'message' }])
    expect((await service.command(type, {}, background.handle)).generation).toBe('background')
    // Private history operations still require an explicit originating handle.
    await expect(service.command('desktop_history_page')).rejects.toThrow('Paged history is unavailable')
    await service.shutdown()
  })
  it('confirmed workspace removal awaits every writer and prevents new opens', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    await service.open(dir)
    await service.command('prompt', { message: 'work' }, a.handle)
    let finish!: () => void
    native.processes[0].stop.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    let removed = false
    const removing = service.removeWorkspace(dir, true).then(() => {
      removed = true
    })
    await vi.waitFor(() => expect(native.processes[0].stop).toHaveBeenCalled())
    expect(removed).toBe(false)
    await expect(service.open(dir)).rejects.toThrow()
    finish()
    await removing
    expect(native.processes.every((process) => process.stop.mock.calls.length === 1)).toBe(true)
    expect(service.runningSessions()).toEqual([])
    expect(service.preferences.workspaces).toEqual([])
    await service.shutdown()
  })
  it('does not submit an attachment after stop or queue recall overtakes its file preparation', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    let release!: (value: any) => void
    vi.spyOn(service.assets, 'prepare').mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const retained = vi.spyOn(service.assets, 'retain')
    const send = service.command('steer', { message: 'pending image', attachmentIds: ['draft'] }, a.handle)
    await service.command('clear_queue', {}, a.handle)
    release({ attachments: [], images: [] })
    await expect(send).rejects.toThrow('cancelled before submission')
    expect(native.processes[0].request.mock.calls.some(([type]: string[]) => type === 'steer')).toBe(false)
    expect(retained).not.toHaveBeenCalled()
    expect(native.processes[0].stop).not.toHaveBeenCalled()
    await service.shutdown()
  })
  it.each([
    ['compact', {}],
    ['prompt', { message: '/compact' }],
    ['prompt', { message: 'Continue after the context filled up' }],
  ])('allows slow compaction before the %s RPC acknowledgement', async (type, args) => {
    const { service, dir } = await fixture()
    const session = await service.open(dir)
    const process = native.processes[0]
    await service.command(type as string, args, session.handle)
    // Native prompt preflight can compact before returning "started"; /compact
    // extension commands can also await the whole operation before "handled".
    expect(process.request).toHaveBeenCalledWith(type, args, 600_000)
    expect(process.stop).not.toHaveBeenCalled()
    await service.shutdown()
  })
  it('keeps native compaction refusals usable and queues messages without waiting for an extension handler', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    const process = native.processes[0]
    process.request.mockRejectedValueOnce(
      Object.assign(new Error('Compaction cancelled'), { code: 'PI_RESPONSE_REJECTED' }),
    )
    await expect(service.command('compact', {}, a.handle)).rejects.toThrow('cancelled')
    expect(process.stop).not.toHaveBeenCalled()
    let release!: (value: unknown) => void
    process.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const pending = service.command('prompt', { message: '/slow-command' }, a.handle)
    await Promise.resolve()
    await service.command('steer', { message: 'adjust course' }, a.handle)
    await service.command('follow_up', { message: 'next question' }, a.handle)
    process.emit({ type: 'queue_update', steering: ['adjust course'], followUp: ['next question'] })
    release({ disposition: 'handled' })
    await pending
    expect((await service.snapshot(a.handle)).queued).toEqual({
      steering: ['adjust course'],
      followUp: ['next question'],
    })
    await service.shutdown()
  })
  it('keeps independent processes, handles and event ownership across selection', async () => {
    const { service, dir, events } = await fixture()
    const a = await service.open(dir),
      b = await service.open(dir)
    await service.command('prompt', { message: 'A' }, a.handle)
    native.processes[0].emit({ type: 'agent_end' })
    expect(service.runningSessions().map((s) => s.status)).toEqual(['working', 'active'])
    expect((await service.snapshot(b.handle)).handle).toBe(b.handle)
    expect((await service.open(dir, a.state.sessionFile)).handle).toBe(a.handle)
    expect(native.processes).toHaveLength(2)
    expect(native.processes[0].stop).not.toHaveBeenCalled()
    native.processes[0].emit({ type: 'agent_settled' })
    expect(events.find((e) => e.type === 'agent_settled').desktopSession).toBe(a.handle)
    expect(service.runningSessions()[0].status).toBe('active')
    await service.shutdown()
    expect(native.processes.every((p) => p.stop.mock.calls.length === 1)).toBe(true)
  })
  it('switches live sessions without listing history or starting another writer, while retaining ownership guards', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir), b = await service.open(dir)
    const list = vi.fn(async () => [])
    ;(service as any).sdk.SessionManager.list = list
    await service.command('prompt', { message: 'keep working' }, a.handle)
    expect((await service.open(dir, a.state.sessionFile)).handle).toBe(a.handle)
    expect((await service.open(dir, b.state.sessionFile)).handle).toBe(b.handle)
    expect(list).not.toHaveBeenCalled()
    expect(native.processes).toHaveLength(2)
    expect(service.runningSessions()[0].status).toBe('working')
    expect(native.processes.every(p => !p.stop.mock.calls.length)).toBe(true)
    const other = join(dir, 'other')
    service.preferences.workspaces.push({ path: other, name: 'Other' })
    await expect(service.open(other, a.state.sessionFile)).rejects.toThrow('does not belong')
    await expect(service.open('/unregistered', a.state.sessionFile)).rejects.toThrow('not registered')
    const live = (service as any).pool.get(a.handle)
    live.mutating = true
    await expect(service.open(dir, a.state.sessionFile)).rejects.toThrow('changing')
    live.mutating = false
    ;(service as any).deleting.add(a.state.sessionFile)
    await expect(service.open(dir, a.state.sessionFile)).rejects.toThrow('being deleted')
    ;(service as any).deleting.clear()
    await service.shutdown()
  })
  it('does not select a warm writer that begins closing before activation resumes', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    let release!: () => void
    native.processes[0].stop.mockImplementation(() => new Promise<void>(resolve => { release = resolve }))
    const opening = service.open(dir, a.state.sessionFile)
    const closing = service.closeSession(a.handle)
    try {
      const result = await opening.then(() => 'selected', error => String(error))
      expect(result).toContain('changing')
      expect(native.processes).toHaveLength(1)
    } finally {
      release()
      await closing
      await service.shutdown()
    }
  })
  it('revalidates cold sessions after a list read, even when another writer opens during that read', async () => {
    const { service, dir } = await fixture()
    const path = join(dir, 'archived.jsonl')
    let finish!: (items: any[]) => void
    ;(service as any).sdk.SessionManager.list = vi.fn(() => new Promise<any[]>(resolve => { finish = resolve }))
    const opening = service.open(dir, path)
    const other = await service.open(dir)
    // Simulate native ownership reconciliation while archive validation is pending.
    const live = (service as any).pool.get(other.handle)
    live.snapshot.state.sessionFile = path
    native.processes[0].path = path
    finish([{ id: 'archived', path, modified: Date.now() }])
    expect((await opening).handle).toBe(other.handle)
    expect(native.processes).toHaveLength(1)
    await service.shutdown()
  })
  it('still discovers archived sessions after an inactive writer exits', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    native.processes[0].emit({ type: 'desktop_error', message: 'Disconnected' })
    await vi.waitFor(() => expect((service as any).pool.get(a.handle).mutating).toBe(false))
    const list = vi.fn(async () => [])
    ;(service as any).sdk.SessionManager.list = list
    const reopened = await service.open(dir, a.state.sessionFile)
    expect(reopened.handle).not.toBe(a.handle)
    expect(list).toHaveBeenCalledTimes(1)
    expect(native.processes).toHaveLength(2)
    expect(native.processes[0].stop).toHaveBeenCalledTimes(1)
    await service.shutdown()
  })
  it('rejects a cold open when its workspace is removed while history discovery is pending', async () => {
    const { service, dir } = await fixture()
    const path = join(dir, 'archived.jsonl')
    let finish!: (items: any[]) => void
    ;(service as any).sdk.SessionManager.list = () => new Promise<any[]>(resolve => { finish = resolve })
    const opening = service.open(dir, path)
    const rejected = expect(opening).rejects.toThrow('not registered')
    await service.removeWorkspace(dir, true)
    finish([{ id: 'archived', path, modified: Date.now() }])
    await rejected
    expect(native.processes).toHaveLength(0)
    await service.shutdown()
  })
  it('protects accepted prompts before agent_start from close, reload, fork, delete and workspace removal', async () => {
    const { service, dir, trash } = await fixture()
    const a = await service.open(dir)
    await service.command('prompt', { message: 'A' }, a.handle)
    await expect(async () => service.closeSession(a.handle)).rejects.toThrow('Stop')
    await expect(async () => service.reload(a.handle)).rejects.toThrow('Stop')
    await expect(service.command('fork', {}, a.handle)).rejects.toThrow('Stop')
    await expect(async () => service.deleteSession(dir, a.state.sessionFile!)).rejects.toThrow('Stop')
    await expect(service.removeWorkspace(dir)).rejects.toThrow('Stop')
    expect(trash).not.toHaveBeenCalled()
    expect(native.processes[0].stop).not.toHaveBeenCalled()
    await service.shutdown()
  })
  it('deduplicates concurrent opens and tracks fork path without changing handle', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    const [one, two] = await Promise.all([
      service.open(dir, a.state.sessionFile),
      service.open(dir, a.state.sessionFile),
    ])
    expect(one.handle).toBe(two.handle)
    await service.command('fork', {}, a.handle)
    const fork = await service.snapshot(a.handle)
    expect(fork.state.sessionFile).toBe(a.state.sessionFile + '-fork')
    expect((await service.open(dir, fork.state.sessionFile)).handle).toBe(a.handle)
    expect(native.processes).toHaveLength(1)
    expect((await service.sessions(dir)).find((s) => s.handle === a.handle)?.path).toBe(
      fork.state.sessionFile,
    )
    expect((await service.sessions(dir)).find((s) => s.path === a.state.sessionFile)?.status).toBe('inactive')
    await service.shutdown()
  })
  it.each(['fork', 'prompt'])(
    'protects unpublished paths during %s until ownership reconciliation',
    async (type) => {
      const { service, dir, trash } = await fixture()
      const a = await service.open(dir)
      const forkPath = a.state.sessionFile + '-new'
      ;(service as any).sdk.SessionManager.list = async () => [
        { id: 'fork', path: forkPath, modified: Date.now(), firstMessage: '', messageCount: 1 },
      ]
      let release!: (result: any) => void
      native.processes[0].request.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve
          }),
      )
      const transition = service.command(
        type,
        type === 'prompt' ? { message: '/extension-fork' } : {},
        a.handle,
      )
      await Promise.resolve()
      await expect(service.open(dir, forkPath)).rejects.toThrow('changing')
      await expect(async () => service.deleteSession(dir, forkPath)).rejects.toThrow('changing')
      native.processes[0].path = forkPath
      release({ disposition: 'handled' })
      await transition
      expect((await service.open(dir, forkPath)).handle).toBe(a.handle)
      expect(native.processes).toHaveLength(1)
      expect(trash).not.toHaveBeenCalled()
      await service.shutdown()
    },
  )
  it('keeps pending extension prompts/dialogs busy and caches UI for startup hydration', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir),
      process = native.processes[0]
    process.emit({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'test',
      statusText: 'ready',
    })
    process.emit({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'other',
      statusText: 'also ready',
    })
    process.emit({ type: 'extension_ui_request', method: 'confirm', id: 'dialog', timeout: 1000 })
    const hydrated = await service.snapshot(a.handle)
    expect(hydrated.ui).toHaveLength(3)
    expect(hydrated.state.isStreaming).toBe(true)
    await expect(async () => service.closeSession(a.handle)).rejects.toThrow('Stop')
    await service.respond({
      type: 'extension_ui_response',
      desktopSession: a.handle,
      id: 'dialog',
      confirmed: true,
    })
    process.request.mockImplementation(async (type: string) =>
      type === 'prompt' ? { disposition: 'handled' } : {},
    )
    await service.command('prompt', { message: '/extension' }, a.handle)
    expect(service.runningSessions()[0].status).toBe('active')
    await service.closeSession(a.handle)
  })
  it('publishes backend permission counts while already running, including responses, expiry and stop', async () => {
    const { service, dir, events } = await fixture()
    const a = await service.open(dir)
    const process = native.processes[0]
    process.emit({ type: 'agent_start' })
    const latest = () => events.filter(e => e.type === 'desktop_sessions_changed').at(-1).sessions[0]
    expect(latest()).toMatchObject({ status: 'working', pendingRequests: 0 })
    process.emit({ type: 'extension_ui_request', method: 'confirm', id: 'one' })
    expect(latest()).toMatchObject({ status: 'working', pendingRequests: 1 })
    process.emit({ type: 'extension_ui_request', method: 'input', id: 'two' })
    expect(latest()).toMatchObject({ status: 'working', pendingRequests: 2 })
    process.send.mockRejectedValueOnce(new Error('Write failed'))
    await expect(service.respond({ desktopSession: a.handle, id: 'one', type: 'extension_ui_response' })).rejects.toThrow('Write failed')
    expect(latest().pendingRequests).toBe(2)
    for (const id of ['one', 'two']) await service.respond({ desktopSession: a.handle, id, type: 'extension_ui_response' })
    expect(latest()).toMatchObject({ status: 'working', pendingRequests: 0 })
    vi.useFakeTimers()
    try {
      process.emit({ type: 'extension_ui_request', method: 'confirm', id: 'expired', timeout: 100 })
      expect(latest().pendingRequests).toBe(1)
      await vi.advanceTimersByTimeAsync(100)
      expect(latest()).toMatchObject({ status: 'working', pendingRequests: 0 })
    } finally { vi.useRealTimers() }
    process.emit({ type: 'extension_ui_request', method: 'confirm', id: 'stop' })
    process.emit({ type: 'desktop_error', message: 'Disconnected' })
    expect(latest()).toMatchObject({ status: 'inactive', pendingRequests: 0 })
    await service.shutdown()
  })
  it('projects one pending request per bubble session and advances it without duplicating the session', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir), b = await service.open(dir)
    const first = native.processes[0], second = native.processes[1]
    first.emit({ type: 'extension_ui_request', method: 'confirm', id: 'one' })
    first.emit({ type: 'extension_ui_request', method: 'confirm', id: 'two' })
    second.emit({ type: 'extension_ui_request', method: 'input', id: 'other' })
    const initial = service.bubbleState().sessions
    expect(initial.map(s => s.handle)).toEqual([a.handle, b.handle])
    expect(initial.filter(s => s.request)).toHaveLength(2)
    expect(initial[0].request?.id).toBe('one')
    await service.answerBubble({ handle: a.handle, epoch: initial[0].epoch, id: 'one', choice: 'confirm' })
    const next = service.bubbleState().sessions
    expect(next.map(s => s.handle)).toEqual([a.handle, b.handle])
    expect(next.filter(s => s.request)).toHaveLength(2)
    expect(next[0].request?.id).toBe('two')
    await expect(service.answerBubble({ handle: a.handle, epoch: initial[0].epoch, id: 'one', choice: 'confirm' })).rejects.toThrow('expired')
    await service.answerBubble({ handle: a.handle, epoch: next[0].epoch, id: 'two', choice: 'cancel' })
    expect(service.bubbleState().sessions.filter(s => s.request)).toHaveLength(1)
    await service.respond({ type: 'extension_ui_response', desktopSession: b.handle, id: 'other', value: 'done' })
    await service.closeSession(a.handle)
    expect(service.bubbleState().sessions.map(s => s.handle)).toEqual([b.handle])
    await service.shutdown()
  })
  it('does not serialize unrelated sessions behind a pending prompt', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir),
      b = await service.open(dir)
    let finish!: (value: any) => void
    native.processes[0].request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const pending = service.command('prompt', { message: '/slow' }, a.handle)
    await Promise.resolve()
    await service.command('get_state', {}, b.handle)
    expect(service.runningSessions()[0].status).toBe('working')
    finish({ disposition: 'handled' })
    await pending
    await service.shutdown()
  })
  it('rejects queued reload during shutdown without spawning a replacement', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    let release!: () => void
    const live = (service as any).pool.get(a.handle)
    live.queue = new Promise<void>((resolve) => {
      release = resolve
    })
    const reload = service.reload(a.handle)
    const stopped = service.shutdown()
    release()
    await expect(reload).rejects.toThrow('shutting down')
    await stopped
    expect(native.processes).toHaveLength(1)
    expect(native.processes[0].stop).toHaveBeenCalledTimes(1)
  })
  it('reserves file ownership until the old writer has actually stopped', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    let release!: () => void
    native.processes[0].stop.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const closing = service.closeSession(a.handle)
    await Promise.resolve()
    await expect(service.open(dir, a.state.sessionFile)).rejects.toThrow('changing')
    release()
    await closing
    expect(native.processes).toHaveLength(1)
  })
  it('shutdown waits for a stop already in progress', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir)
    let release!: () => void
    native.processes[0].stop.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const closing = service.closeSession(a.handle)
    await Promise.resolve()
    let stopped = false
    const shutdown = service.shutdown().then(() => {
      stopped = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(stopped).toBe(false)
    release()
    await Promise.all([closing, shutdown])
    expect(native.processes[0].stop).toHaveBeenCalledTimes(1)
  })
  it('lists lazily persisted empty sessions after close and deletes them without Trash', async () => {
    const { service, dir, trash } = await fixture()
    const a = await service.open(dir)
    await service.closeSession(a.handle)
    expect((await service.sessions(dir))[0]).toMatchObject({ path: a.state.sessionFile, status: 'inactive' })
    const reopened = await service.open(dir, a.state.sessionFile)
    expect(reopened.handle).not.toBe(a.handle)
    await service.deleteSession(dir, a.state.sessionFile!)
    expect(await service.sessions(dir)).toEqual([])
    expect(trash).not.toHaveBeenCalled()
    expect(service.runningSessions()).toEqual([])
  })
  it('does not revive working after settlement arriving before prompt acknowledgement', async () => {
    const { service, dir } = await fixture()
    const a = await service.open(dir),
      process = native.processes[0]
    process.request.mockImplementation(async () => {
      process.emit({ type: 'agent_settled' })
      return { disposition: 'started' }
    })
    await service.command('prompt', { message: 'fast' }, a.handle)
    expect(service.runningSessions()[0].status).toBe('active')
    await service.shutdown()
  })
})
