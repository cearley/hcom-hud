/** One agent as `hcom list --json` reports it, trimmed to what the HUD draws. */
export type HudAgent = {
  /** Display name (`tag-name` when tagged). */
  name: string
  /** The 4-letter handle, as in HCOM_INSTANCE_NAME. */
  baseName: string
  status: string
  statusContext: string
  statusAgeSeconds: number
  unread: number
  tag: string | null
  tool: string
}

/** `ok` after a good refresh; `stale` once refreshes keep failing. */
export type HudHealth = 'ok' | 'stale'

declare module 'claude-code' {
  interface PluginState {
    'hcom-hud': {
      self: Shaped<HudAgent | null>
      roster: Shaped<HudAgent[]>
      health: HudHealth
    }
  }
}
