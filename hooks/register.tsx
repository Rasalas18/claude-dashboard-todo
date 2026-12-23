import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register, RenderChildren } from 'claude-code'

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
// The text of the item shown in full, if any.
const reading = atom({ plugin: 'todo', key: 'reading' } as const, null, { shape: 'reading-1' })
// The "new todo" field: 0 while closed, else its number. Each save moves on to the next
// number, a new key, so the field comes back empty; nothing else may change it mid-typing.
const adding = atom({ plugin: 'todo', key: 'adding' } as const, 0, { shape: 'adding-2' })
const fieldKey = (n: number) => `new-todo-${n}`

const USAGE = 'Usage: /todo <text> · /todo done <n|text> · /todo rm <n|text> · /todo clear · /todo (open the dashboard) · several at once: /todo rm 2 3'

// One list per project folder.
const keyOf = async ($: EngineInterface) => `todo:${await $.session.root()}`
// Show the list as saved now: other sessions in this folder may have changed it.
const sync = async ($: EngineInterface) => {
  const list = ((await $.store.get(await keyOf($))) as Item[] | undefined) ?? []
  await update($, items, () => list)
  return list
}
// The one way to change the list. It writes only over the version it read, and reads again
// when another click, command, tool call or session got there first, so no change is lost.
// `change` returns the same array to leave the list alone.
const mutate = async ($: EngineInterface, change: (list: Item[]) => Item[]) => {
  const key = await keyOf($)
  for (let tries = 0; tries < 10; tries++) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    const list = (value as Item[] | undefined) ?? []
    const next = change(list)
    if (next === list || (await $.store.set(key, next, { ifVersion: version })).isSet) return sync($)
  }
  throw new Error('the list keeps changing, try again')
}

// One line per item, whatever was pasted.
const addItem = ($: EngineInterface, text: string) =>
  mutate($, list => [...list, { text: text.trim().replace(/\s+/g, ' '), done: false }])
const clearDone = async ($: EngineInterface) => {
  let cleared = 0
  await mutate($, list => {
    const keep = list.filter(it => !it.done)
    cleared = list.length - keep.length
    return cleared === 0 ? list : keep
  })
  return cleared
}
// Done only closes an item: nothing reopens it (redo work = add a new item).
const markDone = (list: Item[], rows: number[]) => list.map((it, i) => (rows.includes(i) ? { ...it, done: true } : it))

// Where an item the person saw at `row` is now, -1 when it is gone or changed.
const rowNow = (list: Item[], seen: Item, row: number) => {
  const isSeen = (it?: Item) => it?.text === seen.text && it.done === seen.done
  return isSeen(list[row]) ? row : list.findIndex(isSeen)
}
// The rows named by "3", "2 3", "2,3" (numbers as `shown`) or by an item's text, open items first.
const pick = (list: Item[], shown: Item[], arg: string) => {
  if (/^\d+([\s,]+\d+)*$/.test(arg)) {
    const rows = arg.split(/[\s,]+/).map(n => {
      const seen = shown[Number(n) - 1]
      return seen ? rowNow(list, seen, Number(n) - 1) : -1
    })
    if (!rows.includes(-1)) return rows
  }
  const isNamed = (it: Item) => it.text.toLowerCase() === arg.toLowerCase()
  const open = list.findIndex(it => !it.done && isNamed(it))
  const row = open === -1 ? list.findIndex(isNamed) : open
  return row === -1 ? [] : [row]
}
// done/rm; shared by /todo and Claude's tool. `hits` are the items as they were before.
const closeOrRemove = async ($: EngineInterface, verb: 'done' | 'rm', arg: string) => {
  const shown = await read($, items)
  let hits: Item[] = []
  const list = await mutate($, now => {
    const rows = pick(now, shown.length > 0 ? shown : now, arg)
    hits = rows.map(i => now[i]!)
    if (verb === 'rm') return hits.length === 0 ? now : now.filter((_, i) => !rows.includes(i))
    return hits.every(it => it.done) ? now : markDone(now, rows)
  })
  return { list, hits, wasDone: verb === 'done' && hits.length > 0 && hits.every(it => it.done) }
}
const closeClicked = ($: EngineInterface, row: number, seen: Item) =>
  mutate($, list => {
    const i = rowNow(list, seen, row)
    return i === -1 ? list : markDone(list, [i])
  })

const readGit = async ($: EngineInterface, path: string) => {
  try {
    const branch = (await $.vcs.detect({ path }))?.branch ?? null
    return { branch, changes: branch === null ? 0 : ((await $.vcs.status({ path })).changes?.length ?? 0) }
  } catch {
    return { branch: null, changes: 0 } // not a repository, or no git: the header shows the folder alone
  }
}

// `withGit` also asks git, which costs a process: at turn ends and on opening, not on the timer.
async function refresh($: EngineInterface, { withGit }: { withGit: boolean }) {
  await sync($)
  const root = await $.session.root()
  const [usage, model, turns, now] = await Promise.all([
    $.session.usage(),
    $.session.model(),
    $.session.turns(),
    $.clock.now(),
  ])
  const git = withGit ? await readGit($, root) : undefined
  const next = {
    folder: root.split('/').filter(Boolean).pop() ?? root,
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
  await update($, stats, held => ({ ...next, ...(git ?? { branch: held?.branch ?? null, changes: held?.changes ?? 0 }) }))
}
const refreshSoon = ($: EngineInterface, withGit: boolean) => void refresh($, { withGit }).catch(() => {})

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

// Claude's todo tool: list, add, mark done, remove.
async function runTool($: EngineInterface, { action, item = '' }: { action: string; item?: string }) {
  const show = (list: Item[]) =>
    list.length === 0 ? '(empty)' : list.map((it, j) => `${j + 1}. [${it.done ? 'x' : ' '}] ${it.text}`).join('\n')
  if (action === 'add') {
    if (!item.trim()) return { deny: 'add needs the todo text in `item`' }
    return { result: `Added. List now:\n${show(await addItem($, item))}` }
  }
  if (action === 'done' || action === 'rm') {
    const { list, hits, wasDone } = await closeOrRemove($, action, item.trim())
    if (hits.length === 0) return { deny: `No item "${item}". List:\n${show(list)}` }
    if (wasDone) return { result: `Already done. List:\n${show(list)}` }
    return { result: `${action === 'done' ? 'Done' : 'Removed'}. List now:\n${show(list)}` }
  }
  return { result: show(await sync($)) }
}

type Ui = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>

// Widths, in columns.
const LABEL = 9 // a meter's name
const PCT = 5 // a meter's "100%"
const CARD_SIDES = 4 // round border + one column of padding on each side
const FOCUS_BAR = 1 // kept by a Button to the left of its content
const ARROW = 3 // ▸ with a space on each side, centred under the ?

// The least the scrolling list is worth: one two-line item and the engine's "n more" row.
const MIN_LIST_ROWS = 3
// Rows of all that stays put around the list, margins included.
const fixedRows = (s: Stats | null, show: { usage: boolean; help: boolean; field: boolean }) => {
  const header = s ? 3 : 0
  const usage = s && show.usage ? 5 + (s.ctxPct === undefined ? 2 : 3) + 3 * s.limits.length + (s.cacheWarm === undefined ? 0 : 1) : 0
  const todo = 7 + (show.help ? 2 : 0) + (show.field ? 3 : 0)
  return header + usage + todo
}

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]|\p{Emoji_Presentation}/u
// Rows a text takes at this width, wrapped by word; a word longer than a row is split.
export const rowsOf = (text: string, width: number) => {
  let rows = 1
  let used = 0
  for (const word of text.split(' ')) {
    const size = [...word].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0)
    const end = used === 0 ? size : used + 1 + size
    if (end <= width) used = end
    else if (size <= width) {
      rows++
      used = size
    } else {
      rows += Math.ceil(end / width) - 1
      used = end % width || width
    }
  }
  return rows
}

// The pieces the cards are made of, for a pane this wide.
const parts = ({ Box, Text }: Ui, columns: number) => {
  const Card = ({ title, aside, children }: { title: string; aside?: RenderChildren; children?: RenderChildren }) => (
    <Box flexDirection="column" borderStyle="round" borderColor="promptBorder" paddingX={1} marginBottom={1}>
      <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
        <Text bold color="claude">{title}</Text>
        {aside}
      </Box>
      {children}
    </Box>
  )

  const Chip = ({ bold, dimColor, children }: { bold?: boolean; dimColor?: boolean; children?: RenderChildren }) => (
    <Box paddingX={1} backgroundColor={CHIP}><Text bold={bold} dimColor={dimColor} color="suggestion">{children}</Text></Box>
  )

  // Thin rule bar: ━ used, ─ free, ┼ where usage would be at an even pace.
  const width = Math.max(10, Math.min(32, columns - CARD_SIDES - LABEL - PCT))
  const Meter = ({ label, pct, pace, children }: { label: string; pct: number; pace?: number; children?: RenderChildren }) => {
    const fill = Math.round((Math.min(100, pct) / 100) * width)
    const mark = pace === undefined ? -1 : Math.min(width - 1, Math.round((pace / 100) * width))
    const cell = (i: number) => (i === mark ? (i < fill ? '╋' : '┼') : i < fill ? '━' : '─')
    const bar = Array.from({ length: width }, (_, i) => cell(i)).join('')
    return (
      <Box flexDirection="column" marginBottom={1}>
        <Box flexDirection="row">
          <Box width={LABEL}><Text>{label}</Text></Box>
          <Text color={level(pct)}>{bar.slice(0, fill)}</Text>
          <Text dimColor>{bar.slice(fill)}</Text>
          <Box width={PCT} justifyContent="flex-end"><Text bold color={level(pct)}>{`${Math.round(pct)}%`}</Text></Box>
        </Box>
        <Box flexDirection="row" paddingLeft={LABEL} columnGap={2}>{children}</Box>
      </Box>
    )
  }

  return { Card, Chip, Meter }
}

const drawHeader = ({ Box, Text }: Ui, s: Stats, effortLevel: string | null) => (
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
)

const drawUsage = (ui: Ui, s: Stats, columns: number) => {
  const { Box, Text } = ui
  const { Card, Meter } = parts(ui, columns)

  const drawLimit = (l: Limit) => {
    const label = LIMITS[l.kind]?.name ?? l.kind
    // The figures are the last reply's: past the reset they describe a window that is over.
    if (l.resetsAt && Date.parse(l.resetsAt) <= s.now) {
      return <Meter label={label} pct={0}><Text dimColor>reset since last reply</Text></Meter>
    }
    const out = runsOutIn(l, s.now)
    const pace = elapsedPct(l, s.now)
    const ahead = pace === undefined ? 0 : l.pct - pace
    return (
      <Meter label={label} pct={l.pct} pace={pace}>
        {l.resetsAt && <Text dimColor>resets {dur(Date.parse(l.resetsAt) - s.now)}</Text>}
        {out !== undefined
          ? <Text color="error">⚠ out in {dur(out)}</Text>
          : pace === undefined ? null
          : ahead > 10 ? <Text color="warning">ahead of pace</Text>
          : ahead < -10 ? <Text color="success">under pace</Text>
          : <Text dimColor>on pace</Text>}
      </Meter>
    )
  }

  return (
    <Card title="Usage">
      {s.ctxPct !== undefined ? (
        <Meter label="Context" pct={s.ctxPct}>
          <Text dimColor>{tok(s.ctxTokens ?? 0)} / {tok(s.ctxWindow)}</Text>
          <Text color={level(s.ctxPct)}>{weather(s.ctxPct).icon} {weather(s.ctxPct).word}</Text>
        </Meter>
      ) : (
        <Box marginBottom={1}><Text dimColor>{'Context'.padEnd(LABEL)}waiting for the first reply</Text></Box>
      )}
      {s.limits.map(drawLimit)}
      {s.cacheWarm !== undefined && (
        <Box flexDirection="row">
          <Box width={LABEL}><Text>Cache</Text></Box>
          {s.cacheWarm && s.cacheExpiresAt !== undefined && s.cacheExpiresAt > s.now
            ? <Text color="success">● warm <Text dimColor>· {dur(s.cacheExpiresAt - s.now)} left</Text></Text>
            : <Text dimColor>○ cold</Text>}
        </Box>
      )}
    </Card>
  )
}

// One todo: its number, a circle or tick, the text, and ▸ when two lines are not enough for it.
const drawItem = ($: EngineInterface, { Box, Text, Button }: Ui, it: Item, row: number, at: { digits: number; columns: number; isOpen: boolean }) => {
  const number = `${String(row + 1).padStart(at.digits)} `
  const textWidth = at.columns - CARD_SIDES - FOCUS_BAR - number.length - 2 // 2: the mark and its space
  const hasArrow = at.isOpen || rowsOf(it.text, textWidth) > 2
  const line = (
    <Box flexDirection="row">
      <Box flexShrink={0}>
        <Text dimColor>{number}</Text>
        {it.done ? <Text dimColor>✓ </Text> : <Text color="success">○ </Text>}
      </Box>
      <Box flexGrow={1} flexShrink={1}>
        <Text dimColor={it.done} strikethrough={it.done} maxLines={at.isOpen ? undefined : 2}>{it.text}</Text>
      </Box>
    </Box>
  )
  const toggle = async () => {
    await update($, reading, () => (at.isOpen ? null : it.text))
    if (!at.isOpen) await $.ui.scroll({ to: { key: `read-${row}` }, in: PANE, block: 'start' }).catch(() => {})
  }
  return (
    <Box flexDirection="row">
      <Box flexGrow={1} flexShrink={1}>
        {it.done
          ? <Box paddingLeft={FOCUS_BAR}>{line}</Box>
          : <Button key={`todo-${row}`} plain onPress={() => closeClicked($, row, it)}>{line}</Button>}
      </Box>
      {hasArrow && (
        <Box flexShrink={0} width={ARROW}>
          <Button key={`read-${row}`} plain label={at.isOpen ? 'show less' : 'read in full'} onPress={toggle}>
            <Text bold color="suggestion">{at.isOpen ? ' ▾ ' : ' ▸ '}</Text>
          </Button>
        </Box>
      )}
    </Box>
  )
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
        'Items are numbered from 1 in list order. Removing one renumbers the rest: to remove several, ' +
        'name them all in one call (item: "2 3"), never one number per call.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'done', 'rm'], description: 'done closes an item for good; nothing reopens it (add a new one instead)' },
          item: { type: 'string', description: 'add: the new todo text; done/rm: its number, several numbers ("2 3"), or its exact text' },
        },
        required: ['action'],
      },
      isDeferred: false,
    })
    refreshSoon($, true)
    // ponytail: polls every 20s for clocks, limits and other sessions' changes; turn.complete covers the rest
    $.clock.every(20000, () => refreshSoon($, false))
    void $.ui.open(OPEN)

    return started
  })

  on('tool.run', { tool: 'mcp__todo__todo' }, ($, e) =>
    runTool($, e as unknown as { action: string; item?: string }).catch(err => ({ deny: `todo failed: ${String(err)}` })),
  )

  on('turn.step', async function* ($, e, next) {
    // none on a model that takes no effort: clear the last one's
    if (e.agentId === undefined) void update($, effort, () => (e.effort === undefined ? null : String(e.effort))).catch(() => {})
    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    refreshSoon($, true)
    return done
  })

  on('command.run', { command: 'todo' }, async ($, e) => {
    const args = e.args.trim()
    const [verb = '', ...rest] = args.split(/\s+/)
    const arg = rest.join(' ')

    if (args === '') {
      refreshSoon($, true)
      await $.ui.open(OPEN)
      return { text: 'Dashboard opened.' }
    }
    if (args === 'clear' || args === 'clear done') {
      const n = await clearDone($)
      return { text: `Cleared ${n} done item${n === 1 ? '' : 's'}.` }
    }
    if (verb === 'done' || verb === 'rm') {
      if (arg === '') return { text: USAGE }
      const { hits, wasDone } = await closeOrRemove($, verb, arg)
      const names = hits.map(it => it.text).join(' · ')
      if (hits.length === 0) return { text: `No item "${arg}". ${USAGE}` }
      if (wasDone) return { text: `Already done: ${names}` }
      return { text: `${verb === 'done' ? 'Done' : 'Removed'}: ${names}` }
    }
    await addItem($, args)
    return { text: `Added: ${args}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button, Input } = ui
    const list = await read($, items)
    const s = await read($, stats)
    const field = await read($, adding)
    const isHelp = await read($, showHelp)
    const readingText = await read($, reading)
    const effortLevel = await read($, effort)
    const columns = e.props.bodyColumns ?? 40
    const { Card, Chip } = parts(ui, columns)

    // An item open in full takes the Usage card's rows too, so it reads without scrolling.
    const isReading = list.some(it => it.text === readingText)
    // Only the list scrolls; on a pane too short for that, the whole dashboard does.
    const fixed = fixedRows(s, { usage: !isReading, help: isHelp, field: field > 0 })
    const isPinned = e.props.scroll.bodyRows - fixed >= MIN_LIST_ROWS

    const toggleField = async () => {
      const next = field > 0 ? 0 : 1
      await update($, adding, () => next)
      if (next === 0) return
      // take the keyboard from the prompt, then put the cursor in the field
      await $.ui.open({ ...OPEN, focus: true })
      await $.ui.focus({ requestId: PANE, key: fieldKey(next) })
    }
    const submitField = async (value: string) => {
      if (!value.trim()) return update($, adding, () => 0)
      await addItem($, value)
      // keep typing: the focus goes to the next, empty field, not to the new item
      await update($, adding, () => field + 1)
      await $.ui.focus({ requestId: PANE, key: fieldKey(field + 1) })
      // the new item is the last row: bring it into view (cosmetic, the item is saved)
      await $.ui.scroll({ in: PANE, to: 'end' }).catch(() => {})
    }

    return (
      <Box flexDirection="column">
        {s && drawHeader(ui, s, effortLevel)}
        {s && !isReading && drawUsage(ui, s, columns)}
        <Card
          title="Todo"
          aside={
            <Button key="help" plain label="help" onPress={() => update($, showHelp, v => !v)}>
              <Chip bold>?</Chip>
            </Button>
          }
        >
          {isHelp && (
            <Box marginBottom={1}>
              <Text dimColor wrap="truncate-end">/todo &lt;text&gt; · done &lt;n&gt; · rm &lt;n&gt;</Text>
            </Box>
          )}
          {list.length === 0 && <Text dimColor>Nothing here yet.</Text>}
          <Box key="list" flexDirection="column" overflowY={isPinned ? 'scroll' : undefined}>
            {list.map((it, row) =>
              drawItem($, ui, it, row, { digits: String(list.length).length, columns, isOpen: it.text === readingText }),
            )}
          </Box>
          <Box marginTop={1} flexDirection="column">
            {field > 0 && (
              <Input key={fieldKey(field)} placeholder="What needs doing?" submitLabel="" autoFocus onSubmit={submitField} />
            )}
            {/* + pulled into the card's left padding; the trash stays under the ? */}
            <Box flexDirection="row" justifyContent="space-between" marginLeft={-1}>
              <Button key="add" plain label={field > 0 ? 'cancel' : 'add'} onPress={toggleField}>
                <Chip bold>{field > 0 ? '✕' : '✚'}</Chip>
              </Button>
              <Button key="clear-done" plain label="clear done" onPress={() => clearDone($)}>
                <Chip dimColor={!list.some(it => it.done)}>{'\u{f01b4}' /* Nerd Font md-delete */}</Chip>
              </Button>
            </Box>
          </Box>
        </Card>
      </Box>
    )
  })
}
