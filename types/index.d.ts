export type Item = { text: string; done: boolean }

export type Limit = { kind: string; pct: number; resetsAt?: string }

export type Stats = {
  folder: string
  branch: string | null
  changes: number
  model: string
  turns: number
  startedAt: number
  now: number
  ctxPct?: number
  ctxTokens?: number
  ctxWindow: number
  limits: Limit[]
  usd?: number
  cacheWarm?: boolean
  cacheExpiresAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    todo: { items: Shaped<Item[]>; stats: Shaped<Stats | null>; adding: Shaped<number>; effort: Shaped<string | null>; showHelp: Shaped<boolean>; reading: Shaped<string | null> }
  }
}
