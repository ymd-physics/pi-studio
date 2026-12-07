// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Files } from './Files'
vi.mock('./Markdown', () => ({ CodeBlock: () => null, Markdown: () => null }))
afterEach(cleanup)
it('refreshes only the current folder while preserving an unsaved editor draft', async () => {
  let names = ['note.txt', 'removed.txt']
  let finish: ((data: unknown[]) => void) | undefined
  const files = vi.fn(async (path: string): Promise<any[]> => path ? names.map(name => ({ name, path: 'docs/' + name, isDirectory: false })) : [{ name: 'docs', path: 'docs', isDirectory: true }])
  const readFile = vi.fn(async () => ({ content: 'original', revision: 'original' }))
  window.desktop = { files, readFile, fileStamp: async () => 'unchanged' } as unknown as typeof window.desktop
  render(<Files handle="A" close={() => {}} onDirty={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'docs' }))
  fireEvent.click(await screen.findByRole('button', { name: 'note.txt' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  const editor = screen.getByRole('textbox', { name: 'File editor' }) as HTMLTextAreaElement
  fireEvent.change(editor, { target: { value: 'my unsaved draft' } })
  names = ['note.txt', 'created.txt']
  files.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const refresh = screen.getByRole('button', { name: 'Refresh current folder' }) as HTMLButtonElement
  fireEvent.click(refresh)
  expect(files).toHaveBeenLastCalledWith('docs', 'A')
  expect(refresh.disabled).toBe(true)
  expect(refresh.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(refresh)
  expect(files).toHaveBeenCalledTimes(3)
  await act(async () => finish!(names.map(name => ({ name, path: 'docs/' + name, isDirectory: false }))))
  expect(await screen.findByRole('button', { name: 'created.txt' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'removed.txt' })).toBeNull()
  expect(screen.getByRole('navigation', { name: 'Folder path' }).textContent).toContain('docs')
  expect(editor.value).toBe('my unsaved draft')
  expect(readFile).toHaveBeenCalledTimes(1)
  expect(refresh.disabled).toBe(false)
  expect(refresh.getAttribute('aria-busy')).toBe('false')
})
it('keeps the previous listing on refresh failure and allows a successful retry', async () => {
  const files = vi.fn().mockResolvedValue([{ name: 'old.txt', path: 'old.txt', isDirectory: false }])
  window.desktop = { files } as unknown as typeof window.desktop
  render(<Files handle="A" close={() => {}} onDirty={() => {}} />)
  await screen.findByRole('button', { name: 'old.txt' })
  files.mockRejectedValueOnce(new Error('Directory temporarily unavailable'))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh current folder' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Directory temporarily unavailable')
  expect(screen.getByRole('button', { name: 'old.txt' })).toBeTruthy()
  files.mockResolvedValueOnce([{ name: 'new.txt', path: 'new.txt', isDirectory: false }])
  fireEvent.click(screen.getByRole('button', { name: 'Refresh current folder' }))
  await screen.findByRole('button', { name: 'new.txt' })
  expect(screen.queryByRole('button', { name: 'old.txt' })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})
it('ignores a stale refresh response after navigating to another folder', async () => {
  let finish: ((data: unknown[]) => void) | undefined
  const files = vi.fn().mockResolvedValue([{ name: 'docs', path: 'docs', isDirectory: true }])
  window.desktop = { files } as unknown as typeof window.desktop
  render(<Files handle="A" close={() => {}} onDirty={() => {}} />)
  const folder = await screen.findByRole('button', { name: 'docs' })
  files.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh current folder' }))
  files.mockResolvedValueOnce([{ name: 'nested.txt', path: 'docs/nested.txt', isDirectory: false }])
  fireEvent.click(folder)
  await screen.findByRole('button', { name: 'nested.txt' })
  await act(async () => finish!([{ name: 'stale.txt', path: 'stale.txt', isDirectory: false }]))
  expect(screen.queryByRole('button', { name: 'stale.txt' })).toBeNull()
  expect(screen.getByRole('button', { name: 'nested.txt' })).toBeTruthy()
})
it('reloads clean text but preserves a draft when the disk changes again', async () => {
  let disk = 'original'
  window.desktop = {
    files: async () => [{name:'note.txt', path:'note.txt', isDirectory:false}],
    fileStamp: async () => disk,
    readFile: async () => ({content:disk, revision:disk}),
  } as unknown as typeof window.desktop
  render(<Files handle="A" close={() => {}} onDirty={() => {}} />)
  fireEvent.click(await screen.findByRole('button', {name:'note.txt'}))
  fireEvent.click(await screen.findByRole('button', {name:'Edit'}))
  const editor = screen.getByRole('textbox', {name:'File editor'}) as HTMLTextAreaElement
  disk = 'first rewrite'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(editor.value).toBe(disk)
  await act(async () => { fireEvent.change(editor, {target:{value:'my draft'}}) })
  disk = 'second rewrite'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(editor.value).toBe('my draft')
  expect(screen.getByRole('region', {name:'File changed on disk'}).textContent).toContain(disk)
})
it('starts a terminal in the selected folder or the parent of the selected file', async () => {
  const openTerminal = vi.fn(async () => {})
  window.desktop = { files: async (directory: string) => directory ? [{ name:'notes.md', path:'docs/notes.md', isDirectory:false }] : [{ name:'docs', path:'docs', isDirectory:true }] } as unknown as typeof window.desktop
  render(<Files close={() => {}} onDirty={() => {}} openTerminal={openTerminal} />)
  const folder = await screen.findByRole('button', {name:'docs'})
  fireEvent.contextMenu(folder)
  fireEvent.click(screen.getByRole('menuitem', {name:'New terminal here'}))
  fireEvent.click(folder)
  fireEvent.contextMenu(await screen.findByRole('button', {name:'notes.md'}))
  fireEvent.click(screen.getByRole('menuitem', {name:'New terminal in containing folder'}))
  fireEvent.contextMenu(screen.getByRole('button', {name:'notes.md'}).parentElement!)
  fireEvent.click(screen.getByRole('menuitem', {name:'New terminal here'}))
  expect(openTerminal.mock.calls).toEqual([['docs'], ['docs'], ['docs']])
})
it('opens the current directory or the containing folder without launching the selected file', async () => {
  const openFileExternally = vi.fn(async () => {})
  window.desktop = { openFileExternally, files: async (dir: string) => dir ? [{name:'report.pdf',path:'docs/report.pdf',isDirectory:false}] : [{name:'docs',path:'docs',isDirectory:true}] } as unknown as typeof window.desktop
  render(<Files handle="A" close={() => {}} onDirty={() => {}} />)
  const folder = await screen.findByRole('button', {name:'docs'})
  await act(async () => fireEvent.click(screen.getByRole('button',{name:/Open in Finder|Open folder externally/})))
  fireEvent.click(folder)
  const file = await screen.findByRole('button',{name:'report.pdf'})
  fireEvent.contextMenu(file)
  await act(async () => fireEvent.click(screen.getByRole('menuitem',{name:/Open containing folder/})))
  expect(openFileExternally.mock.calls).toEqual([['A',''],['A','docs']])
})
it('ignores a stale file read after a newer selection has been edited', async () => {
  const deferred: Record<string, (data: { content: string; revision: string }) => void> = {}
  window.desktop = {
    files: vi.fn(async () => ['A', 'B'].map((name) => ({ name, path: name, isDirectory: false }))),
    readFile: vi.fn(
      (path) =>
        new Promise((resolve) => {
          deferred[path] = resolve
        }),
    ),
  } as unknown as typeof window.desktop
  render(<Files close={() => {}} onDirty={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'A' }))
  fireEvent.click(screen.getByRole('button', { name: 'B' }))
  await act(async () => deferred.B({ content: 'B original', revision: 'B' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'File editor' }), { target: { value: 'B draft' } })
  await act(async () => deferred.A({ content: 'A original', revision: 'A' }))
  expect((screen.getByRole('textbox', { name: 'File editor' }) as HTMLTextAreaElement).value).toBe('B draft')
})
