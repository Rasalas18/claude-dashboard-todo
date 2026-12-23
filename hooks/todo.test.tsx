import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Item } from '../types'
import { rowsOf, runsOutIn } from './register'

type On = Parameters<TestBody>[1]
type Engine = Parameters<TestBody>[0]

const NOW = Date.parse('2026-12-10T00:00:00Z')
const LONG = 'a long todo '.repeat(20).trim()

const pane = ({ bodyColumns = 40, bodyRows = 20 } = {}) => ({
  plugin: 'todo',
  component: 'Pane',
  requestId: 'todo',
  surface: 'terminal',
  props: { title: 'Todo', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows }, view: {} },
} as const)

const todo = (text: string, done = false): Item => ({ text, done })

// Everything beneath the mod: a versioned store like the engine's, and a session.
const world = (on: On, saved: Item[] = [], usage: object = {}) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const put = (key: string, value: unknown) => store.set(key, { value, version: (store.get(key)?.version ?? 0) + 1 })
  const w = {
    root: '/a',
    list: () => ((store.get(`todo:${w.root}`)?.value as Item[] | undefined) ?? []).map(it => `${it.done ? 'x' : 'o'} ${it.text}`),
    // what another session does: write behind the mod's back
    write: (list: Item[]) => put(`todo:${w.root}`, list),
  }
  if (saved.length > 0) w.write(saved)
  on('store.get', async (_, e) => {
    const held = store.get(e.key) ?? { value: undefined, version: 0 }
    await Promise.resolve()
    return { ...held }
  })
  on('store.set', async (_, e) => {
    await Promise.resolve()
    const version = store.get(e.key)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    put(e.key, e.value)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: version + 1 } }
  })
  on('session.root', () => ({ value: w.root }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1000 }, rateLimits: [], ...usage } }) as never)
  on('session.model', () => ({ value: 'claude-x' }))
  on('session.turns', () => ({ value: 1 }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('vcs.detect', () => null)
  on('command.register', () => ({ value: { command: 'todo' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__todo__todo' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.focus', { plugin: '*' }, () => ({}))
  return w
}

const start = ($: Engine) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve() }
const run = async ($: Engine, args: string) =>
  (await $.command.run({ command: 'todo', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })).text
const tool = async ($: Engine, action: string, item?: string) =>
  (await $.tool.call({ tool: 'mcp__todo__todo', action, item } as never)) as { result?: unknown; isError?: boolean; text?: string }

test('commands: add, done, rm, clear, one list per folder', async ($, on) => {
  const w = world(on)
  await run($, 'milk')
  await run($, 'bread')
  await run($, 'done 1')
  expect(w.list()).toEqual(['x milk', 'o bread'])
  await run($, 'rm bread')
  expect(await run($, 'rm 9')).toMatch(/No item "9"/)
  w.root = '/b'
  await run($, 'other')
  expect(await run($, 'rm milk')).toMatch(/No item/)
  w.root = '/a'
  expect(await run($, 'clear done')).toBe('Cleared 1 done item.')
  expect(w.list()).toEqual([])
})

test('done or rm without an item adds nothing', async ($, on) => {
  const w = world(on)
  expect(await run($, 'done')).toMatch(/^Usage/)
  expect(await run($, 'rm')).toMatch(/^Usage/)
  expect(w.list()).toEqual([])
})

test("Claude's tool: add, done, rm, list", async ($, on) => {
  world(on)
  await tool($, 'add', 'fix login')
  await tool($, 'add', 'write docs')
  await tool($, 'done', '1')
  await tool($, 'done', '1') // done again: stays done, nothing reopens
  await tool($, 'rm', 'write docs')
  expect(String((await tool($, 'list')).result)).toBe('1. [x] fix login')
  const missing = await tool($, 'rm', '7')
  expect(missing.isError).toBe(true)
  expect(missing.text).toMatch(/No item "7"/)
})

test('changes that overlap are all kept', async ($, on) => {
  const w = world(on, [todo('a'), todo('b')])
  await Promise.all([tool($, 'add', 'c'), tool($, 'done', 'a'), run($, 'd')])
  expect(w.list().sort()).toEqual(['o b', 'o c', 'o d', 'x a'])
})

test('several numbers in one call all mean the list as it was', async ($, on) => {
  const w = world(on, ['A', 'B', 'C', 'D'].map(t => todo(t)))
  await tool($, 'rm', '2 3')
  expect(w.list()).toEqual(['o A', 'o D'])
  await tool($, 'rm', '1, 9') // one of them is missing: nothing goes
  expect(w.list()).toEqual(['o A', 'o D'])
})

test('a text names the open item before a done one', async ($, on) => {
  const w = world(on, [todo('fix', true), todo('fix')])
  expect(await run($, 'done Fix')).toBe('Done: fix')
  expect(w.list()).toEqual(['x fix', 'x fix'])
})

test('a number or a click means the item on screen, whatever another session did', async ($, on) => {
  const w = world(on, [todo('milk'), todo('bread'), todo('eggs')])
  await start($)
  await settle()
  const ui = await $.ui.mount(pane())
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(texts.filter(t => /^\d+ $/.test(t))).toEqual(['1 ', '2 ', '3 '])
  w.write([todo('bread'), todo('eggs')])
  await run($, 'rm 2') // bread on screen, eggs in the store
  expect(w.list()).toEqual(['o eggs'])
  await settle()
  w.write([todo('new'), todo('eggs')])
  await ui.press({ key: 'todo-0' }) // eggs on screen
  expect(w.list()).toEqual(['o new', 'x eggs'])
  await ui.unmount()
})

test('the add field keeps its place when the list changes, and comes back empty after a save', async ($, on) => {
  const w = world(on, [todo('a')])
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'add' })
  const key = (await ui.find({ type: 'Input' }))?.key
  await tool($, 'add', 'from Claude')
  expect((await ui.find({ type: 'Input' }))?.key).toBe(key)
  await ui.input({ key: key!, text: ' two\nlines ', kind: 'submit' })
  expect(w.list()).toEqual(['o a', 'o from Claude', 'o two lines'])
  const next = (await ui.find({ type: 'Input' }))?.key
  expect(next).toBeDefined()
  expect(next === key).toBe(false)
  await ui.press({ key: 'add' })
  expect(await ui.find({ type: 'Input' })).toBeUndefined()
  await ui.unmount()
})

test('a long item opens in full and can always be closed', async ($, on) => {
  world(on)
  await tool($, 'add', 'short')
  await tool($, 'add', LONG)
  const lines = async (ui: { find: (q: never) => Promise<{ props: Record<string, unknown> } | undefined> }) =>
    (await ui.find({ type: 'Text', text: LONG } as never))?.props.maxLines
  const ui = await $.ui.mount(pane())
  expect(await ui.find({ key: 'read-0' })).toBeUndefined() // short: nothing to open
  expect(await lines(ui as never)).toBe(2)
  await ui.press({ key: 'read-1' })
  expect(await lines(ui as never)).toBeUndefined()
  await ui.unmount()
  // so wide that two lines would do: the arrow stays while the item is open
  const wide = await $.ui.mount(pane({ bodyColumns: 200 }))
  await wide.press({ key: 'read-1' })
  expect(await wide.find({ key: 'read-1' })).toBeUndefined()
  await wide.unmount()
})

test('only the list scrolls, unless what is around it leaves no room', async ($, on) => {
  const limits = ['five_hour', 'seven_day'].map(kind => ({ kind, percentUsed: 10, resetsAt: '2026-12-10T02:00:00Z' }))
  world(on, [todo('a')], { context: { window: 1000, percent: 10, tokens: 100 }, rateLimits: limits, promptCache: { isWarm: false } })
  await start($)
  await settle()
  const isPinned = async (bodyRows: number) => {
    const ui = await $.ui.mount(pane({ bodyRows }))
    const found = (await ui.findAll({ type: 'Box' })).some(b => b.props.overflowY === 'scroll')
    await ui.unmount()
    return found
  }
  expect(await isPinned(33)).toBe(true) // a 900px-high monitor
  expect(await isPinned(27)).toBe(false)
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'help' })
  await ui.press({ key: 'add' })
  await ui.unmount()
  expect(await isPinned(30)).toBe(false) // enough without the help and the field
})

test('a limit past its reset shows no old figure', async ($, on) => {
  world(on, [], { rateLimits: [{ kind: 'five_hour', percentUsed: 95, resetsAt: '2026-12-09T23:00:00Z' }] })
  await start($)
  await settle()
  const ui = await $.ui.mount(pane())
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(texts.includes('95%')).toBe(false)
  expect(texts.includes('reset since last reply')).toBe(true)
  await ui.unmount()
})

test('rows a text takes', () => {
  expect(rowsOf('one two', 10)).toBe(1)
  expect(rowsOf('one two three', 10)).toBe(2)
  expect(rowsOf('see https://example.com/long/path', 10)).toBe(4) // a long word is split
  expect(rowsOf('日本語日本語', 10)).toBe(2) // two columns each
})

test('7d pace', () => {
  // 3.5 days in, 70% used: runs out in 1.5 days, before the reset 3.5 days away
  const out = runsOutIn({ kind: 'seven_day', pct: 70, resetsAt: '2026-12-13T12:00:00Z' }, NOW)
  expect(Math.round((out ?? 0) / 3600e3)).toBe(36)
  // 3.5 days in, 20% used: fine
  expect(runsOutIn({ kind: 'seven_day', pct: 20, resetsAt: '2026-12-13T12:00:00Z' }, NOW)).toBeUndefined()
})
