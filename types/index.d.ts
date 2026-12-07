export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Cache = { isWarm: boolean; expiresAt?: number; ttlMinutes: number; recacheTokens?: number }
export type Context = { tokens?: number; window: number; percent?: number }
export type Snapshot = { limits: Limit[]; cache: Cache | null; context: Context | null; costUsd: number | null }

declare module 'claude-code' {
  interface PluginState {
    'prompt-bar': {
      snapshot: Shaped<Snapshot>
      now: number
      isRewriting: boolean
      note: string | null
      isArmed: boolean
      preview: string | null
    }
  }
}
