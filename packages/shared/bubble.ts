import type { Theme } from './themes'
import type { TerminalInfo } from './terminal'
import { sessionDisplayStatus } from './session-activity'

export const bubblePadding = 16
export const bubbleRailWidth = 52
export const bubbleSizes = { small: 1, standard: 1.25, medium: 1.5 } as const
export type BubbleSize = keyof typeof bubbleSizes
export const isBubbleSize = (value: unknown): value is BubbleSize => typeof value === 'string' && Object.hasOwn(bubbleSizes, value)
export const bubbleScale = (size?: BubbleSize) => bubbleSizes[size ?? 'small']
export const bubbleGroupOrder = ['active', 'working', 'subagents', 'waiting', 'terminal', 'terminalRunning'] as const
export type BubbleGroup = typeof bubbleGroupOrder[number]
export const bubbleRailHeight = (groups: number) => 72 + (groups ? groups * 26 + (groups - 1) * 2 : 14)
export const terminalDisplayStatus = (state: TerminalInfo['state']) => state === 'running' ? 'terminalRunning' as const : 'terminal' as const
export interface BubbleSession {
  handle: string
  epoch: number
  workspace: string
  name: string
  status: 'active' | 'working'
  subagentActivity?: import('./session-activity').SubagentActivity
  request?: { id: string; method: string; title: string; message: string; options: string[] }
}
export type BubbleTerminal = Pick<TerminalInfo, 'id' | 'name' | 'workspace' | 'state'>
export interface BubbleState {
  language: 'en' | 'zh-CN'
  size?: BubbleSize
  sessions: BubbleSession[]
  terminals?: BubbleTerminal[]
  theme?: { mode: Theme | 'system'; day?: Theme; night?: Theme }
}
export function bubbleGroups(data: BubbleState) {
  return bubbleGroupOrder.map(key => {
    const items: (BubbleSession | BubbleTerminal)[] = key === 'terminal' || key === 'terminalRunning'
      ? (data.terminals || []).filter(t => terminalDisplayStatus(t.state) === key)
      : data.sessions.filter(s => sessionDisplayStatus(s.status, !!s.request, s.subagentActivity) === key)
    const stale = key === 'subagents' && items.every(s => 'subagentActivity' in s && !!s.subagentActivity?.stale)
    return { key, items, stale }
  }).filter(group => group.items.length)
}
export interface BubbleLayout { x: number; y: number; panelX: number; panelY: number; width: number; height: number; side: 'left' | 'right' }
export function bubbleGeometry(anchor: {x:number;y:number}, area: {x:number;y:number;width:number;height:number}, railHeight: number, strip = true, scale = 1) {
  const pad = bubblePadding, gap = 8 * scale, rw = bubbleRailWidth * scale
  const clamp = (v:number, lo:number, hi:number) => Math.round(Math.max(lo, Math.min(hi, v)))
  const point = { x: clamp(anchor.x, area.x + pad, area.x + area.width - rw - pad), y: clamp(anchor.y, area.y + pad, area.y + area.height - railHeight - pad) }
  const leftRoom = point.x - area.x - pad - gap, rightRoom = area.x + area.width - point.x - rw - pad - gap
  const left = leftRoom >= 296 * scale || leftRoom >= rightRoom
  const width = Math.max(1, Math.min(296 * scale, Math.max(leftRoom, rightRoom)))
  // Keep the native frame stable while hovering: no resize/focus round-trip.
  const height = Math.min(380 * scale, area.height)
  const frameWidth = strip ? area.width : Math.min(area.width, rw + width + gap + 2 * pad)
  const x = strip ? area.x : clamp(point.x - pad - (left ? width + gap : 0), area.x, area.x + area.width - frameWidth)
  const y = clamp(point.y - pad, area.y, area.y + area.height - height)
  const rx = point.x - x, ry = point.y - y
  return { anchor: point, frame: { x, y, width: frameWidth, height }, layout: { x: rx, y: ry, panelX: left ? rx - gap - width : rx + rw + gap, panelY: pad, width, height: height - 2 * pad, side: left ? 'left' as const : 'right' as const } }
}
export type BubbleChoice = {handle: string; epoch: number; id: string; choice: 'cancel' | 'confirm' | number}
export interface BubbleAPI {
  position(fn:(layout:BubbleLayout)=>void):()=>void
  hit(interactive:boolean):Promise<void>
  state():Promise<BubbleState>
  layout(height:number):Promise<BubbleLayout>
  drag(phase:'start'|'move'|'end', point:{x:number;y:number}):Promise<void>
  restore(handle?:string):Promise<void>
  answer(choice:BubbleChoice):Promise<void>
  changed(fn:()=>void):()=>void
}
declare global { interface Window { bubble: BubbleAPI } }
