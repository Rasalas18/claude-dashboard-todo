import { expect, test } from 'claude-code/testing'

import { runsOutIn } from './register'

const PANE = {
  plugin: 'todo',
  component: 'Pane',
  requestId: 'todo',
  surface: 'terminal',
  props: { title: 'Todo', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

test('add, done, rm, per folder', async ($, on) => {
  on('command.register', () => ({ value: { command: 'todo' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  let root = '/a'
  on('session.root', () => ({ value: root }))
  on('clock.every', () => ({ value: undefined }))
  on('ui.focus', { plugin: '*' }, () => ({}))
  const store = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const run = (args: string) =>
    $.command.run({
      command: 'todo',
      args,
      origin: { kind: 'composer' },
      presentation: { isFullscreen: false, columns: 80 },
    })

  await run('milk')
  await run('bread')
  await run('done 1')
  await run('rm bread')
  expect((await run('rm 9')).text).toMatch(/No item "9"/)

  // another folder has its own list
  root = '/b'
  await run('other')
  expect((await run('rm milk')).text).toMatch(/No item/)
  root = '/a'
  await run('')

  const ui = await $.ui.mount(PANE)
  // the dashboard's own add field
  await ui.press({ key: 'add' })
  await ui.input({ key: 'new-todo-1', text: 'from the pane', kind: 'submit' })
  // the field stays open, empty, under a new key
  expect(await ui.find({ type: 'Input', key: 'new-todo-2' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: 'from the pane' }))?.text).toBe('from the pane')
  const rows = await ui.findAll({ type: 'Text' })
  const milk = rows.find(r => r.text === 'milk')
  expect(milk?.props.strikethrough).toBe(true)
  await ui.unmount()
})

test('7d pace', () => {
  const now = Date.parse('2026-12-10T00:00:00Z')
  // 3.5 days in, 70% used: runs out in 1.5 days, before the reset 3.5 days away
  const out = runsOutIn({ kind: 'seven_day', pct: 70, resetsAt: '2026-12-13T12:00:00Z' }, now)
  expect(Math.round((out ?? 0) / 3600e3)).toBe(36)
  // 3.5 days in, 20% used: fine
  expect(runsOutIn({ kind: 'seven_day', pct: 20, resetsAt: '2026-12-13T12:00:00Z' }, now)).toBeUndefined()
})

test('Claude can use the todo tool', async ($, on) => {
  on('session.root', () => ({ value: '/c' }))
  const store = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })

  const call = (action: string, item?: string) =>
    $.tool.call({ tool: 'mcp__todo__todo', action, item } as never)

  await call('add', 'fix login')
  await call('add', 'write docs')
  await call('done', '1')
  await call('done', '1') // done again: stays done, nothing reopens
  await call('rm', 'write docs')
  const listed = (await call('list')) as { result?: unknown }
  expect(String(listed.result)).toBe('1. [x] fix login')
  const missing = (await call('rm', '7')) as { isError?: boolean; text?: string }
  expect(missing.isError).toBe(true)
  expect(missing.text).toMatch(/No item "7"/)
})

test('a click closes the item it drew, even if another session changed the list', async ($, on) => {
  on('session.root', () => ({ value: '/d' }))
  on('tool.register', () => ({ value: { tool: 'mcp__todo__todo' } }))
  on('clock.every', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'todo' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const store = new Map<string, unknown>([
    ['todo:/d', [{ text: 'milk', done: false }, { text: 'bread', done: false }, { text: 'eggs', done: false }]],
  ])
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // another session removes "milk": this pane still shows milk, bread, eggs
  store.set('todo:/d', [{ text: 'bread', done: false }, { text: 'eggs', done: false }])
  await ui.press({ key: 'todo-1' }) // the "bread" row
  expect(store.get('todo:/d')).toEqual([{ text: 'bread', done: true }, { text: 'eggs', done: false }])
  await ui.unmount()
})
