import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Item, Limit, Stats } from '../types'

const PANE = 'todo'
const TITLE = 'Dashboard'
// A visible hit area behind the dashboard's icon buttons.
const CHIP = '#3b3f51'
// Transparent: the terminal's own background (and its opacity) shows through.
const OPEN = { id: PANE, title: TITLE, backgroundColor: 'transparent' } as const
const items = atom({ plugin: 'todo', key: 'items' } as const, [], { shape: 'items-2' })
const stats = atom({ plugin: 'todo', key: 'stats' } as const, null, { shape: 'stats-1' })
// The main thread's reasoning effort, as its last model request carried it.
const effort = atom({ plugin: 'todo', key: 'effort' } as const, null, { shape: 'effort-1' })
// Whether the Todo card shows its command help.
const showHelp = atom({ plugin: 'todo', key: 'showHelp' } as const, false, { shape: 'help-1' })
// Whether the dashboard shows its "new todo" field.
const adding = atom({ plugin: 'todo', key: 'adding' } as const, false, { shape: 'adding-1' })

const USAGE = 'Usage: /todo <text> · /todo done <n|text> · /todo rm <n|text> · /todo clear · /todo (open the dashboard)'

// One list per project folder.
const keyOf = async ($: EngineInterface) => `todo:${await $.session.root()}`
const load = async ($: EngineInterface) => ((await $.store.get(await keyOf($))) as Item[] | undefined) ?? []
const save = async ($: EngineInterface, list: Item[]) => {
  await $.store.set(await keyOf($), list)
  await update($, items, () => list)
}
const addItem = async ($: EngineInterface, text: string) =>
  save($, [...(await load($)), { text, done: false }])
const clearDone = async ($: EngineInterface) => {
  const list = await load($)
  const keep = list.filter(it => !it.done)
  await save($, keep)
  return list.length - keep.length
}
// Done only closes an item: nothing reopens it (redo work = add a new item).
const markDone = (list: Item[], i: number) => list.map((it, j) => (j === i ? { ...it, done: true } : it))
// A click names the row it drew; another session may have changed the list since,
// so find that item again by its text before closing it.
const closeClicked = async ($: EngineInterface, j: number, text: string) => {
  const list = await load($)
  const i = list[j]?.text === text && !list[j]!.done ? j : list.findIndex(it => it.text === text && !it.done)
  if (i === -1) return update($, items, () => list)
  return save($, markDone(list, i))
}

async function refresh($: EngineInterface) {
  const saved = await load($) // other sessions in this folder may have changed it
  await update($, items, () => saved)
  const root = await $.session.root()
  const [usage, model, turns, now] = await Promise.all([
    $.session.usage(),
    $.session.model(),
    $.session.turns(),
    $.clock.now(),
  ])
  let branch: string | null = null
  let changes = 0
  try {
    branch = (await $.vcs.detect({ path: root }))?.branch ?? null
    if (branch !== null) changes = (await $.vcs.status({ path: root })).changes?.length ?? 0
  } catch {
    // not a repository, or no git: the header shows the folder alone
  }
  const next: Stats = {
    folder: root.split('/').filter(Boolean).pop() ?? root,
    branch,
    changes,
    model,
    turns,
    startedAt: usage.startedAt,
    now,
    ctxPct: usage.context.percent,
    ctxTokens: usage.context.tokens,
    ctxWindow: usage.context.window,
    limits: usage.rateLimits.map(l => ({ kind: l.kind, pct: l.percentUsed, resetsAt: l.resetsAt })),
    usd: usage.cost?.usd,
    cacheWarm: usage.promptCache?.isWarm,
    cacheExpiresAt: usage.promptCache?.expiresAt,
  }
  await update($, stats, () => next)
}

const dur = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000))
  if (m < 60) return `${m}m`
  const hr = Math.floor(m / 60)
  return hr < 24 ? `${hr}h${String(m % 60).padStart(2, '0')}m` : `${Math.floor(hr / 24)}d${hr % 24}h`
}
const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`)
const level = (pct: number) => (pct >= 85 ? 'error' : pct >= 60 ? 'warning' : 'success')

// Single-column glyphs: they line up in every font.
const WEATHER = [
  { upTo: 25, icon: '☀', word: 'clear' },
  { upTo: 50, icon: '☁', word: 'cloudy' },
  { upTo: 75, icon: '☂', word: 'showers' },
  { upTo: 90, icon: '☇', word: 'storm' },
  { upTo: Infinity, icon: '↯', word: 'compact soon' },
]
const weather = (pct: number) => WEATHER.find(w => pct < w.upTo)!

const LIMITS: Record<string, { name: string; ms?: number }> = {
  five_hour: { name: '5h', ms: 5 * 3600e3 },
  seven_day: { name: '7d', ms: 7 * 86400e3 },
  spend_limit: { name: 'spend' },
}
// Share of the window's time already gone, 0-100; undefined when unknown.
const elapsedPct = (l: Limit, now: number) => {
  const ms = LIMITS[l.kind]?.ms
  if (!ms || !l.resetsAt) return undefined
  return Math.max(0, Math.min(100, (1 - (Date.parse(l.resetsAt) - now) / ms) * 100))
}
// At the current pace, how long until the 7d window runs out, if before its reset.
export const runsOutIn = (l: Limit, now: number) => {
  if (l.kind !== 'seven_day' || !l.resetsAt || l.pct <= 0 || l.pct >= 100) return undefined
  const left = Date.parse(l.resetsAt) - now
  const elapsed = 7 * 86400e3 - left
  if (left <= 0 || elapsed < 0.7 * 86400e3) return undefined // too early in the week to judge
  const out = ((100 - l.pct) * elapsed) / l.pct
  return out < left ? out : undefined
}

// Index from "3" or from an item's text (case-insensitive).
const find = (list: Item[], arg: string) => {
  const n = Number(arg)
  if (Number.isInteger(n) && list[n - 1]) return n - 1
  return list.findIndex(it => it.text.toLowerCase() === arg.toLowerCase())
}

// done/rm on the item named by number or text; shared by /todo and Claude's tool.
const closeOrRemove = async ($: EngineInterface, verb: 'done' | 'rm', arg: string) => {
  const list = await load($)
  const i = find(list, arg)
  const hit = list[i]
  const wasDone = verb === 'done' && hit?.done === true
  if (!hit || wasDone) return { list, hit, wasDone }
  const next = verb === 'done' ? markDone(list, i) : list.filter((_, j) => j !== i)
  await save($, next)
  return { list: next, hit, wasDone }
}

// Claude's todo tool: list, add, mark done, remove.
async function runTool($: EngineInterface, { action, item = '' }: { action: string; item?: string }) {
  const show = (list: Item[]) =>
    list.length === 0 ? '(empty)' : list.map((it, j) => `${j + 1}. [${it.done ? 'x' : ' '}] ${it.text}`).join('\n')
  if (action === 'add') {
    if (!item.trim()) return { deny: 'add needs the todo text in `item`' }
    await addItem($, item.trim())
    return { result: `Added. List now:\n${show(await load($))}` }
  }
  if (action === 'done' || action === 'rm') {
    const { list, hit, wasDone } = await closeOrRemove($, action, item.trim())
    if (!hit) return { deny: `No item "${item}". List:\n${show(list)}` }
    if (wasDone) return { result: `Already done. List:\n${show(list)}` }
    return { result: `${action === 'done' ? 'Done' : 'Removed'}. List now:\n${show(list)}` }
  }
  return { result: show(await load($)) }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'todo',
      description: 'Open the dashboard (context, usage, todos for this folder), or add/tick/remove a todo',
      argumentHint: '[<text> | done <n|text> | rm <n|text> | clear]',
    })
    await $.tool.register({
      name: 'todo',
      title: 'Todo',
      description:
        "Read or change the user's todo list for the current project folder, shown in their dashboard pane. " +
        'Use it when the user asks to add, tick off or remove a todo, or to note follow-up work left for later. ' +
        'Items are numbered from 1 in list order.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'done', 'rm'], description: 'done closes an item for good; nothing reopens it (add a new one instead)' },
          item: { type: 'string', description: 'add: the new todo text; done/rm: its number or exact text' },
        },
        required: ['action'],
      },
      isDeferred: false,
    })
    void refresh($).catch(() => {})
    // ponytail: polls every 20s for clocks and limits; turn.complete covers the rest
    $.clock.every(20000, () => void refresh($).catch(() => {}))
    void $.ui.open(OPEN)

    return started
  })

  on('tool.run', { tool: 'mcp__todo__todo' }, ($, e) =>
    runTool($, e as unknown as { action: string; item?: string }).catch(err => ({ deny: `todo failed: ${String(err)}` })),
  )

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined && e.effort !== undefined) void update($, effort, () => String(e.effort)).catch(() => {})
    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    void refresh($).catch(() => {})
    return done
  })

  on('command.run', { command: 'todo' }, async ($, e) => {
    // ponytail: re-reads the store on each command; last write wins if two sessions write at the same instant
    const args = e.args.trim()
    const [verb = '', ...rest] = args.split(/\s+/)
    const arg = rest.join(' ')

    if (args === '') {
      void refresh($).catch(() => {})
      await $.ui.open(OPEN)
      return { text: 'Dashboard opened.' }
    } else if (args === 'clear') {
      const n = await clearDone($)
      return { text: `Cleared ${n} done item${n === 1 ? '' : 's'}.` }
    } else if ((verb === 'done' || verb === 'rm') && arg !== '') {
      const { hit, wasDone } = await closeOrRemove($, verb, arg)
      if (!hit) return { text: `No item "${arg}". ${USAGE}` }
      if (wasDone) return { text: `Already done: ${hit.text}` }
      return { text: `${verb === 'done' ? 'Done' : 'Removed'}: ${hit.text}` }
    }
    await addItem($, args)
    return { text: `Added: ${args}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const list = await read($, items)
    const s = await read($, stats)
    const isAdding = await read($, adding)
    const isHelp = await read($, showHelp)
    const effortLevel = await read($, effort)
    const LABEL = 9
    const PCT = 5
    const CARD = 4 // round border + one column of padding on each side
    const W = Math.max(10, Math.min(32, (e.props.bodyColumns ?? 40) - CARD - LABEL - PCT))
    const Card = ({ title, aside, children }: { title: string; aside?: RenderChildren; children?: RenderChildren }) => (
      <Box flexDirection="column" borderStyle="round" borderColor="promptBorder" paddingX={1} marginBottom={1}>
        <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
          <Text bold color="claude">{title}</Text>
          {aside}
        </Box>
        {children}
      </Box>
    )

    // Thin rule bar: ━ used, ─ free, ┼ where usage would be at an even pace.
    const Meter = ({ label, pct, pace, children }: { label: string; pct: number; pace?: number; children?: RenderChildren }) => {
      const fill = Math.round((Math.min(100, pct) / 100) * W)
      const mark = pace === undefined ? -1 : Math.min(W - 1, Math.round((pace / 100) * W))
      const cell = (i: number) => (i === mark ? (i < fill ? '╋' : '┼') : i < fill ? '━' : '─')
      const used = Array.from({ length: fill }, (_, i) => cell(i)).join('')
      const free = Array.from({ length: W - fill }, (_, i) => cell(fill + i)).join('')
      return (
        <Box flexDirection="column" marginBottom={1}>
          <Box flexDirection="row">
            <Box width={LABEL}><Text>{label}</Text></Box>
            <Text color={level(pct)}>{used}</Text>
            <Text dimColor>{free}</Text>
            <Box width={PCT} justifyContent="flex-end"><Text bold color={level(pct)}>{`${Math.round(pct)}%`}</Text></Box>
          </Box>
          <Box flexDirection="row" paddingLeft={LABEL} columnGap={2}>{children}</Box>
        </Box>
      )
    }

    const open = list.filter(it => !it.done).length

    return (
      <Box flexDirection="column">
        {s && (
          <Box flexDirection="column" paddingX={1} marginBottom={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold color="claude">{s.folder}</Text>
              {s.branch && (
                <Text color="suggestion">
                  ⎇ {s.branch}{s.changes > 0 && <Text color="warning"> ±{s.changes}</Text>}
                </Text>
              )}
            </Box>
            <Text dimColor wrap="truncate-end">
              {s.model.replace(/^claude-/, '').replace(/^./, c => c.toUpperCase())}
              {effortLevel && ` ${effortLevel}`}
              {' · '}{dur(s.now - s.startedAt)} · {s.turns} turn{s.turns === 1 ? '' : 's'}
              {s.usd !== undefined ? ` · $${s.usd.toFixed(2)}` : ''}
            </Text>
          </Box>
        )}

        {s && (
          <Card title="Usage">
            {s.ctxPct !== undefined ? (
              <Meter label="Context" pct={s.ctxPct}>
                <Text dimColor>{tok(s.ctxTokens ?? 0)} / {tok(s.ctxWindow)}</Text>
                <Text color={level(s.ctxPct)}>{weather(s.ctxPct).icon} {weather(s.ctxPct).word}</Text>
              </Meter>
            ) : (
              <Box marginBottom={1}><Text dimColor>{'Context'.padEnd(LABEL)}waiting for the first reply</Text></Box>
            )}

            {s.limits.map(l => {
              const out = runsOutIn(l, s.now)
              const pace = elapsedPct(l, s.now)
              const ahead = pace === undefined ? 0 : l.pct - pace
              return (
                <Meter label={LIMITS[l.kind]?.name ?? l.kind} pct={l.pct} pace={pace}>
                  {l.resetsAt && <Text dimColor>resets {dur(Date.parse(l.resetsAt) - s.now)}</Text>}
                  {out !== undefined
                    ? <Text color="error">⚠ out in {dur(out)}</Text>
                    : pace === undefined ? null
                    : ahead > 10 ? <Text color="warning">ahead of pace</Text>
                    : ahead < -10 ? <Text color="success">under pace</Text>
                    : <Text dimColor>on pace</Text>}
                </Meter>
              )
            })}

            {s.cacheWarm !== undefined && (
              <Box flexDirection="row">
                <Box width={LABEL}><Text>Cache</Text></Box>
                {s.cacheWarm && s.cacheExpiresAt !== undefined && s.cacheExpiresAt > s.now
                  ? <Text color="success">● warm <Text dimColor>· {dur(s.cacheExpiresAt - s.now)} left</Text></Text>
                  : <Text dimColor>○ cold</Text>}
              </Box>
            )}
          </Card>
        )}

        <Card
          title="Todo"
          aside={
            <Button key="help" plain label="help" onPress={() => update($, showHelp, v => !v)}>
              <Box paddingX={1} backgroundColor={CHIP}><Text bold color="suggestion">?</Text></Box>
            </Button>
          }
        >
          {isHelp && (
            <Box marginBottom={1}>
              <Text dimColor wrap="truncate-end">/todo &lt;text&gt; · done &lt;n&gt; · rm &lt;n&gt;</Text>
            </Box>
          )}
          {list.length === 0 && <Text dimColor>Nothing here yet.</Text>}
          {list.map((it, j) =>
            it.done ? (
              <Text dimColor>
                ✓ <Text strikethrough>{it.text}</Text>
              </Text>
            ) : (
              <Button key={`todo-${j}`} plain onPress={() => closeClicked($, j, it.text)}>
                <Text color="success">○ </Text>
                <Text>{it.text}</Text>
              </Button>
            ),
          )}
          <Box marginTop={1} flexDirection="column">
            {isAdding && (
              <Input
                // a fresh key per item: the field comes back empty after each save
                key={`new-todo-${list.length}`}
                placeholder="What needs doing?"
                submitLabel=""
                autoFocus
                onSubmit={async value => {
                  if (!value.trim()) return update($, adding, () => false)
                  await addItem($, value.trim())
                  // keep typing: the focus stays in the (new, empty) field, not on the new item
                  await $.ui.focus({ requestId: PANE, key: `new-todo-${(await load($)).length}` })
                }}
              />
            )}
            {/* + pulled into the card's left padding; the trash stays under the ? */}
            <Box flexDirection="row" justifyContent="space-between" marginLeft={-1}>
              <Button
                key="add"
                plain
                label={isAdding ? 'cancel' : 'add'}
                onPress={async () => {
                  const next = !(await read($, adding))
                  await update($, adding, () => next)
                  if (next) {
                    // take the keyboard from the prompt, then put the cursor in the field
                    await $.ui.open({ ...OPEN, focus: true })
                    await $.ui.focus({ requestId: PANE, key: `new-todo-${(await load($)).length}` })
                  }
                }}
              >
                <Box paddingX={1} backgroundColor={CHIP}><Text bold color="suggestion">{isAdding ? '✕' : '✚'}</Text></Box>
              </Button>
              <Button key="clear-done" plain label="clear done" onPress={() => clearDone($)}>
                <Box paddingX={1} backgroundColor={CHIP}>
                  <Text color="suggestion" dimColor={list.length === open}>{'\u{f01b4}' /* Nerd Font md-delete */}</Text>
                </Box>
              </Button>
            </Box>
          </Box>
        </Card>
      </Box>
    )
  })
}
