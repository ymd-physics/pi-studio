import { expect, it } from 'vitest'
import { bubbleGeometry, bubbleGroups, bubbleRailHeight, bubbleScale, bubbleSizes, isBubbleSize } from './bubble'
import type { BubbleState } from './bubble'

it('groups parent sessions exclusively and terminals by the existing running flag', () => {
  const base = { handle: 'one', epoch: 1, workspace: 'W', name: 'Session', status: 'active' as const }
  const state: BubbleState = { language: 'en', sessions: [base, { ...base, handle: 'busy', status: 'working', subagentActivity: { count: 5, stale: false } }, { ...base, handle: 'child', subagentActivity: { count: 7, stale: true } }, { ...base, handle: 'wait', status: 'working', request: { id: 'q', method: 'confirm', title: 'Q', message: '', options: [] } }], terminals: [
    { id: 'a', name: 'a', workspace: 'W', state: 'starting' }, { id: 'b', name: 'b', workspace: 'W', state: 'ready' }, { id: 'c', name: 'c', workspace: 'W', state: 'running' },
  ] }
  const groups = bubbleGroups(state)
  expect(groups.map(g => [g.key, g.items.length])).toEqual([['active',1],['working',1],['subagents',1],['waiting',1],['terminal',2],['terminalRunning',1]])
  expect(groups.find(g => g.key === 'subagents')?.stale).toBe(true)
  expect(bubbleRailHeight(groups.length)).toBe(238)
})
it.each(Object.keys(bubbleSizes) as (keyof typeof bubbleSizes)[])('scales %s geometry and keeps rail and details inside screen bounds', size => {
  const scale = bubbleScale(size), height = Math.ceil(bubbleRailHeight(6) * scale)
  expect(bubbleScale()).toBe(1)
  expect(isBubbleSize(size)).toBe(true)
  expect(isBubbleSize('large')).toBe(false)
  for (const strip of [true, false]) for (const area of [{x: -1280, y: 40, width:1280, height:800}, {x:0,y:0,width:800,height:600}]) {
    for (const anchor of [{x:-3000,y:-100}, {x:2000,y:2000}]) {
      const g = bubbleGeometry(anchor, area, height, strip, scale)
      expect(g.anchor.x).toBeGreaterThanOrEqual(area.x + 16)
      expect(g.anchor.x + 52 * scale).toBeLessThanOrEqual(area.x + area.width - 16)
      expect(g.anchor.y + height).toBeLessThanOrEqual(area.y + area.height - 16)
      expect(g.layout.x + 52 * scale).toBeLessThanOrEqual(g.frame.width)
      expect(g.layout.y + height).toBeLessThanOrEqual(g.frame.height)
      expect(g.layout.panelX).toBeGreaterThanOrEqual(0)
      expect(g.layout.panelX + g.layout.width).toBeLessThanOrEqual(g.frame.width)
      expect(g.layout.width).toBe(296 * scale)
    }
  }
})
it('places the same native frame independent of hover, clamping on every monitor edge', () => {
  const area = { x: -1280, y: 40, width: 1280, height: 800 }
  for (const point of [{x:-3000,y:-100}, {x:300,y:2000}, {x:-600,y:400}]) {
    const g = bubbleGeometry(point, area, 238)
    expect(g.anchor.x).toBeGreaterThanOrEqual(area.x + 16)
    expect(g.anchor.y).toBeGreaterThanOrEqual(area.y + 16)
    expect(g.anchor.x + 52).toBeLessThanOrEqual(area.x + area.width - 16)
    expect(g.anchor.y + 238).toBeLessThanOrEqual(area.y + area.height - 16)
    expect(g.layout.x).toBe(g.anchor.x - g.frame.x)
    expect(g.layout.y).toBe(g.anchor.y - g.frame.y)
    expect(g.layout.panelX).toBeGreaterThanOrEqual(0)
    expect(g.layout.panelX + g.layout.width).toBeLessThanOrEqual(g.frame.width)
  }
  expect(bubbleGeometry({x:-1250,y:100},area,182).layout.side).toBe('right')
  expect(bubbleGeometry({x:-90,y:100},area,182).layout.side).toBe('left')
})
