import { contextBridge, ipcRenderer } from 'electron'
import type { BubbleAPI } from '../../packages/shared/bubble'
const invoke = (method: string, ...args: unknown[]) => ipcRenderer.invoke('bubble:invoke', method, ...args)
const api: BubbleAPI = {
  position: fn => {
    const cb = (_e: Electron.IpcRendererEvent, value: Parameters<typeof fn>[0]) => fn(value)
    ipcRenderer.on('bubble:position', cb)
    return () => ipcRenderer.removeListener('bubble:position', cb)
  },
  hit: value => invoke('hit', value), state: () => invoke('state'), layout: height => invoke('layout', height),
  drag: (phase, point) => invoke('drag', phase, point), restore: handle => invoke('restore', handle), answer: choice => invoke('answer', choice),
  changed: fn => {
    const cb = () => fn()
    ipcRenderer.on('bubble:changed', cb)
    return () => ipcRenderer.removeListener('bubble:changed', cb)
  },
}
contextBridge.exposeInMainWorld('bubble', api)
