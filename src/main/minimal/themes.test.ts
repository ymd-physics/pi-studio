import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isTheme, resolveTheme, themeKeys, themes } from '../../../packages/shared/themes'
vi.mock('./runtime', () => ({ discoverPi: async () => ({ version: 'fixture', cli: '/fixture/pi' }), loadSessionManager: async () => ({}) }))
import { DesktopService } from './service'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
it.each([undefined, 'obsolete', 'small', 'standard', 'medium'])('loads floating size %s and persists a valid choice across restarts', async saved => {
  const dir = await mkdtemp(join(tmpdir(), 'bubble-size-'))
  directories.push(dir)
  await writeFile(join(dir, 'preferences.json'), JSON.stringify({ bubbleSize: saved, theme: 'pine' }))
  const service = new DesktopService(dir, () => {})
  expect((await service.boot()).preferences.bubbleSize).toBe(['small', 'standard', 'medium'].includes(saved!) ? saved : 'small')
  for (const size of ['small', 'standard', 'medium'] as const) {
    expect((await service.updatePreferences({ bubbleSize: size })).bubbleSize).toBe(size)
    expect(service.bubbleState().size).toBe(size)
  }
  expect((await service.updatePreferences({ bubbleSize: 'bad' as any })).bubbleSize).toBe('medium')
  await service.shutdown()
  const reopened = new DesktopService(dir, () => {})
  expect((await reopened.boot()).preferences).toMatchObject({ bubbleSize: 'medium', theme: 'pine' })
  await reopened.shutdown()
})
it('offers only active themes and preserves fixed/automatic choices', () => {
  expect(themeKeys).toEqual(['light', 'pine', 'dark', 'ocean'])
  expect(Object.values(themes)).not.toContain('Grove')
  expect(isTheme('celadon')).toBe(false)
  expect(resolveTheme('system', false, 'light', 'ocean')).toBe('light')
  expect(resolveTheme('system', true, 'light', 'ocean')).toBe('ocean')
  expect(resolveTheme('dark', false)).toBe('dark')
  expect(isTheme('snow')).toBe(false)
  expect(isTheme('pine')).toBe(true)
  expect(themes.pine).toBe('Pine Shade')
  expect(Object.values(themes)).not.toContain('Snow Mountain')
  expect(resolveTheme('system', false, 'pine', 'dark')).toBe('pine')
})
it.each(['shelf', 'native', 'unknown'])('drops retired terminal input preference %s on boot and the next save', async terminalInputStyle => {
  const dir = await mkdtemp(join(tmpdir(), 'terminal-preference-retirement-'))
  directories.push(dir)
  await writeFile(join(dir, 'preferences.json'), JSON.stringify({ terminalInputStyle, terminalFontSize: 18, theme: 'ocean' }))
  const service = new DesktopService(dir, () => {})
  const { preferences } = await service.boot()
  expect(preferences).not.toHaveProperty('terminalInputStyle')
  expect(preferences).toMatchObject({ terminalFontSize: 18, theme: 'ocean' })
  await service.updatePreferences({ enterToSend: false })
  expect(JSON.parse(await readFile(join(dir, 'preferences.json'), 'utf8'))).not.toHaveProperty('terminalInputStyle')
  await service.shutdown()
})
it.each(['theme', 'fixedTheme', 'dayTheme', 'nightTheme'] as const)('migrates retired Snow Mountain in %s to Pine Shade across boot and saving', async key => {
  const dir = await mkdtemp(join(tmpdir(), 'snow-theme-'))
  directories.push(dir)
  await writeFile(join(dir, 'preferences.json'), JSON.stringify({ theme: 'system', [key]: 'snow' }))
  const service = new DesktopService(dir, () => {})
  expect((await service.boot()).preferences[key]).toBe('pine')
  await service.updatePreferences({ enterToSend: false })
  expect(JSON.parse(await readFile(join(dir, 'preferences.json'), 'utf8'))[key]).toBe('pine')
  await service.shutdown()
})
it.each(['theme', 'fixedTheme', 'dayTheme', 'nightTheme'] as const)('migrates retired Grove in %s to Light without touching other preferences', async key => {
  const dir = await mkdtemp(join(tmpdir(), 'theme-retirement-'))
  directories.push(dir)
  await writeFile(join(dir, 'preferences.json'), JSON.stringify({ theme: 'system', [key]: 'celadon', font: 'literary', terminalInputStyle: 'native' }))
  const service = new DesktopService(dir, () => {})
  const boot = await service.boot()
  expect(boot.preferences[key]).toBe('light')
  expect(boot.preferences.font).toBe('literary')
  expect(boot.preferences).not.toHaveProperty('terminalInputStyle')
  await service.updatePreferences({ enterToSend: false })
  expect(JSON.parse(await readFile(join(dir, 'preferences.json'), 'utf8'))[key]).toBe('light')
  await service.shutdown()
})
