import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { TerminalService } from './terminal-service'

// Real local PTY + actual zsh, never the operator's configuration or history.
async function fixture(rc: string) {
  const home = await mkdtemp(join(tmpdir(), 'terminal-integration-'))
  await writeFile(join(home, '.zshrc'), rc)
  const records: any[] = []
  let output = '', service: TerminalService
  service = new TerminalService(record => {
    records.push(record)
    if (record.type === 'desktop_terminal_output') {
      output += record.data
      queueMicrotask(() => { try { service.acknowledge(record.id, record.sequence) } catch {} })
    }
  }, () => [{ path: home, name: 'Fixture' }], {
    HOME: home, ZDOTDIR: home, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8',
    TERMINAL_INHERITED_FIXTURE: 'inherited-value',
  }, 'test', resolve('resources/terminal/zsh-integration.zsh'))
  const { id } = await service.create(home)
  service.attach(id)
  const ready = () => vi.waitFor(() => expect(service.list()[0]).toMatchObject({ state: 'ready', promptContext: 'start' }), { timeout: 5000 })
  await ready()
  const run = async (command: string) => {
    const prompts = records.filter(record => record.type === 'desktop_terminal_sessions' && record.terminals[0]?.state === 'ready').length
    service.write(id, command + '\r')
    await vi.waitFor(() => expect(records.filter(record => record.type === 'desktop_terminal_sessions' && record.terminals[0]?.state === 'ready').length).toBeGreaterThan(prompts), { timeout: 5000 })
    await ready()
  }
  return { home, id, service, records, run, ready, output: () => output, cleanup: async () => { await service.shutdown(); await rm(home, { recursive: true, force: true }) } }
}
it('reports live Python environments and preserves native and empty prompts through activation and deactivation', async () => {
  const f = await fixture(`PROMPT='native> '\nHISTFILE=$HOME/history\nSAVEHIST=0\n`)
  try {
    const venv = join(f.home, 'analysis env')
    execFileSync('/usr/bin/python3', ['-m', 'venv', '--without-pip', venv])
    await f.run(`source '${venv}/bin/activate'`)
    await f.run(`print -r -- "$PS1" > activated-prompt`)
    expect(await readFile(join(f.home, 'activated-prompt'), 'utf8')).toBe('(analysis env) native> \n')
    expect(f.service.list()[0]).toMatchObject({ environment: { venv: 'analysis env' } })
    await vi.waitFor(() => expect(f.output()).toContain('(analysis env) native> '))
    await f.run('deactivate')
    expect(f.service.list()[0].environment).toEqual({})
    await f.run(`print -r -- "$PS1" > restored-prompt`)
    expect(await readFile(join(f.home, 'restored-prompt'), 'utf8')).toBe('native> \n')
    await f.run(`export CONDA_PREFIX=/tmp/research CONDA_DEFAULT_ENV=research CONDA_SHLVL=1`)
    expect(f.service.list()[0]).toMatchObject({ environment: { conda: 'research' } })
    await f.run(`source '${venv}/bin/activate'`)
    expect(f.service.list()[0]).toMatchObject({ environment: { conda: 'research', venv: 'analysis env' } })
    await f.run('deactivate; unset CONDA_PREFIX CONDA_DEFAULT_ENV CONDA_SHLVL')
    expect(f.service.list()[0].environment).toEqual({})
    await f.run(`RPROMPT='right> '; PROMPT=''`)
    await f.run(`print -r -- "$PS1|$RPROMPT" > empty-prompt; RPROMPT=''`)
    expect(await readFile(join(f.home, 'empty-prompt'), 'utf8')).toBe('|right> \n')
    await f.run(`print -r -- "$PS1|$RPROMPT" > empty-prompt`)
    expect(await readFile(join(f.home, 'empty-prompt'), 'utf8')).toBe('|\n')
  } finally { await f.cleanup() }
}, 15000)
it.each([false, true])('native line editing, completion and interactive input with user menu-select=%s', async menuSelect => {
  const f = await fixture(`
PROMPT='fixture> '
HISTFILE=$HOME/history
SAVEHIST=0
setopt interactivecomments
autoload -Uz compinit
compinit -i -D
${menuSelect ? "zstyle ':completion:*' menu select" : ''}
_proofargs() { compadd alpha alpine beta; }
proofcmd() { print -r -- "$*" > custom-completion; }
compdef _proofargs proofcmd
`)
  try {
    expect(f.service.list()[0].reason).toBeUndefined()
    expect(f.service.list()[0]).not.toHaveProperty('inputStyle')
    await vi.waitFor(() => expect(f.output()).toContain('fixture> '))
    const durations: Array<[number, string]> = [
      [-1, '0.00 s'], [0, '0.00 s'], [0.25, '0.25 s'], [59.99, '59.99 s'],
      [60, '1 m 00 s'], [61.9, '1 m 01 s'], [3599.99, '59 m 59 s'],
      [3600, '1 h 00 m 00 s'], [3661.8, '1 h 01 m 01 s'],
      [86399.9, '23 h 59 m 59 s'], [86400, '1 d 00 h 00 m 00 s'],
      [90061.9, '1 d 01 h 01 m 01 s'], [172800, '2 d 00 h 00 m 00 s'],
    ]
    for (const [i, [seconds, expected]] of durations.entries()) {
      await f.run(`_terminal_proof_duration ${seconds}; print -r -- "duration-${i}:$REPLY"`)
      await vi.waitFor(() => expect(f.output()).toContain(`duration-${i}:${expected}`))
    }
    await writeFile(join(f.home, 'unique file.txt'), 'FILE-COMPLETION\n')
    await mkdir(join(f.home, 'space folder'))
    await f.run('cat unique\t > completed-file')
    expect(await readFile(join(f.home, 'completed-file'), 'utf8')).toBe('FILE-COMPLETION\n')
    await f.run('proofcmd bet\t')
    expect(await readFile(join(f.home, 'custom-completion'), 'utf8')).toBe('beta\n')
    await f.run("printf '%s' \"$TERMINAL_INHERITED_FIXTURE\" > inherited")
    expect(await readFile(join(f.home, 'inherited'), 'utf8')).toBe('inherited-value')
    await f.run(`print -r -- '${'界'.repeat(1400)}' > large-command`)
    expect(await readFile(join(f.home, 'large-command'), 'utf8')).toBe('界'.repeat(1400) + '\n')
    // Ctrl+C is native input even at an idle prompt; no extra wake widget or Enter.
    await f.run('unexecuted\x03')
    f.service.write(f.id, "read -rs 'answer?Secret: '; printf '%s' \"$answer\" > reply\r")
    await vi.waitFor(() => expect(f.output()).toContain('Secret:'), { timeout: 5000 })
    expect(f.service.list()[0].state).toBe('running')
    f.service.write(f.id, 'private-fixture-input\r')
    await f.ready()
    expect(await readFile(join(f.home, 'reply'), 'utf8')).toBe('private-fixture-input')
    expect(f.output()).not.toContain('private-fixture-input')
    expect(JSON.stringify(f.records.filter(record => record.type !== 'desktop_terminal_output'))).not.toContain('private-fixture-input')
    f.service.write(f.id, 'if true; then\r')
    await vi.waitFor(() => expect(f.service.list()[0]).toMatchObject({ state: 'ready', promptContext: 'cont' }))
    f.service.write(f.id, '\x03')
    await f.ready()
    expect(f.records.filter(record => record.type === 'desktop_terminal_error')).toEqual([])
    await f.service.close(f.id)
    expect(f.service.list()).toEqual([])
  } finally { await f.cleanup() }
}, 15000)
