import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { HudAgent, HudHealth } from '../types'

const PANE = 'hcom-roster'
const REFRESH_MS = 3000
const NUDGE_MS = 500
// Consecutive failures before the band goes stale, then a wall-clock pause
// so a broken hcom is not respawned on every tick or nudge.
const FAILURES_BEFORE_STALE = 3
const BACKOFF_MS = 60000
const ROSTER_ROWS = 20
// process.run defaults to the session cwd, which a Bash command may delete;
// hcom needs no particular directory (same trick as hcom's bundled mod).
const CWD = '/'

// Bump a shape tag when HudAgent's fields change: it declines older values.
const self = atom({ plugin: 'hcom-hud', key: 'self' } as const, null, { shape: 'agent-1' })
const roster = atom({ plugin: 'hcom-hud', key: 'roster' } as const, [], { shape: 'agent-1' })
const health = atom({ plugin: 'hcom-hud', key: 'health' } as const, 'ok' as HudHealth)

type $ = EngineInterface

/** Parses `hcom list --json`; skips rows without a handle. */
export function parseRoster(stdout: string): HudAgent[] {
  const rows: unknown = JSON.parse(stdout)
  if (!Array.isArray(rows)) throw new Error('hcom list --json did not return an array')
  const agents: HudAgent[] = []
  for (const row of rows as Record<string, unknown>[]) {
    const baseName = typeof row.base_name === 'string' ? row.base_name : ''
    if (!baseName) continue
    agents.push({
      name: typeof row.name === 'string' && row.name ? row.name : baseName,
      baseName,
      status: typeof row.status === 'string' ? row.status : 'unknown',
      statusContext: typeof row.status_context === 'string' ? row.status_context : '',
      statusAgeSeconds: typeof row.status_age_seconds === 'number' ? row.status_age_seconds : 0,
      unread: typeof row.unread_count === 'number' ? row.unread_count : 0,
      tag: typeof row.tag === 'string' && row.tag ? row.tag : null,
      tool: typeof row.tool === 'string' ? row.tool : '',
    })
  }
  return agents
}

/** Theme color for a status word. */
export function statusColor(status: string): string {
  switch (status) {
    case 'active':
      return 'success'
    case 'listening':
      return 'suggestion'
    case 'blocked':
      return 'warning'
    default:
      return 'inactive'
  }
}

export function age(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  return `${Math.round(seconds / 3600)}h`
}

// Module state: reset by register on each (re)load.
let handle: string | undefined
let command: string[] = ['hcom']
let timer: Timer | undefined
let nudgeTimer: Timer | undefined
let starting: Promise<void> | undefined
let isEnded = false
let running = false
let failures = 0
let retryAt = 0
let isLogged = false
let lastJson = ''

async function refresh($: $): Promise<void> {
  if (!handle || running) return
  if (retryAt > 0 && (await $.clock.now()) < retryAt) return
  running = true
  try {
    const result = await $.process.run([...command, 'list', '--json'], {
      cwd: CWD,
      timeoutMs: 10000,
    })
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || result.stdout || 'hcom list failed')
    }
    const agents = parseRoster(result.stdout)
    const wasStale = failures >= FAILURES_BEFORE_STALE
    failures = 0
    retryAt = 0
    if (wasStale) await update($, health, () => 'ok' as HudHealth)
    // Only write on change: every write redraws the band and pane.
    const json = JSON.stringify(agents)
    if (json === lastJson) return
    lastJson = json
    const me = agents.find(agent => agent.baseName === handle) ?? null
    const others = agents.filter(agent => agent !== me)
    await update($, self, () => me)
    await update($, roster, () => (me ? [me, ...others] : others))
  } catch (error) {
    failures++
    if (failures >= FAILURES_BEFORE_STALE) {
      retryAt = (await $.clock.now()) + BACKOFF_MS
      await update($, health, () => 'stale' as HudHealth)
      if (!isLogged) {
        isLogged = true
        $.ui.log(`hcom-hud: cannot read hcom list; band is stale: ${String(error)}`)
      }
    }
  } finally {
    running = false
  }
}

/**
 * Reads the handle, registers /hcom and starts the poller, once per load.
 * Called from session.start and from every activity hook, so the mod also
 * comes up in a loaded copy that never saw session.start.
 */
function ensureStarted($: $): Promise<void> {
  if (isEnded) return Promise.resolve()
  starting ??= start($)
  return starting
}

async function start($: $): Promise<void> {
  handle = (await $.env.get('HCOM_INSTANCE_NAME')) || undefined
  if (!handle) return
  // Native hcom launches pin the exact hcom binary; otherwise use PATH.
  try {
    const raw = await $.env.get('HCOM_MOD_COMMAND')
    const parsed: unknown = raw ? JSON.parse(raw) : undefined
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every(part => typeof part === 'string' && part)
    ) {
      command = parsed as string[]
    }
  } catch {
    // Malformed HCOM_MOD_COMMAND: use `hcom` on PATH.
  }
  await $.command.register({ name: 'hcom', description: 'Show hcom agents in a pane' })
  timer?.cancel()
  timer = $.clock.every(REFRESH_MS, () => void refresh($))
  void refresh($)
}

/** Refresh soon after activity, coalescing bursts (status settles after hooks run). */
async function nudge($: $): Promise<void> {
  await ensureStarted($)
  if (!handle) return
  nudgeTimer?.cancel()
  nudgeTimer = $.clock.after(NUDGE_MS, () => void refresh($))
}

export const register: Register = on => {
  // A reload reruns register: stop the previous version's timers first.
  timer?.cancel()
  nudgeTimer?.cancel()
  handle = undefined
  command = ['hcom']
  timer = undefined
  nudgeTimer = undefined
  starting = undefined
  isEnded = false
  running = false
  failures = 0
  retryAt = 0
  isLogged = false
  lastJson = ''

  on('session.start', async ($, e, next) => {
    // Print (-p) sessions have no band to draw: stay off for this load.
    if (!e.isInteractive) isEnded = true
    await ensureStarted($)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // /clear and /resume keep the process (and the hcom instance) going.
    if (e.reason !== 'clear' && e.reason !== 'resume') {
      timer?.cancel()
      nudgeTimer?.cancel()
      timer = undefined
      handle = undefined
      isEnded = true
    }
    return next(e)
  })

  // Nudges never block or fail the event they ride on.
  on('prompt.submit', ($, e, next) => {
    void nudge($).catch(() => {})
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    void nudge($).catch(() => {})
    return ran
  })

  on('turn.complete', ($, e, next) => {
    void nudge($).catch(() => {})
    return next(e)
  })

  on('command.run', { command: 'hcom' }, async $ => {
    await $.ui.open({ id: PANE, title: 'hcom' })
    return { text: 'hcom roster opened.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const me = await read($, self)
    if (!me) return next(e)
    const isStale = (await read($, health)) === 'stale'
    const { Box, Text } = $.ui.resolve(e)
    const color = isStale ? 'inactive' : statusColor(me.status)

    return (
      <Box flexDirection="row">
        <Text color={color}>◉ </Text>
        <Text weight="bold" dimColor={isStale}>
          {me.baseName}
        </Text>
        <Text dimColor> · </Text>
        <Text color={color}>{isStale ? '?' : me.status}</Text>
        {me.statusContext !== '' && !isStale && (
          <Box flexShrink={1}>
            <Text dimColor wrap="truncate-end">
              {' '}({me.statusContext})
            </Text>
          </Box>
        )}
        <Text dimColor> · </Text>
        {me.unread > 0 && !isStale ? (
          <Text color="warning">✉ {me.unread}</Text>
        ) : (
          <Text dimColor>✉ {me.unread}</Text>
        )}
        {me.tag !== null && (
          <Box flexShrink={1}>
            <Text dimColor wrap="truncate-end">
              {' '}· #{me.tag}
            </Text>
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const agents = await read($, roster)
    const isStale = (await read($, health)) === 'stale'
    const shown = agents.slice(0, ROSTER_ROWS)
    const more = agents.length - shown.length

    return (
      <Box flexDirection="column">
        {isStale && <Text color="warning">hcom is not answering; showing the last known roster.</Text>}
        {agents.length === 0 && <Text dimColor>No hcom agents.</Text>}
        {shown.map(agent => (
          <Box key={agent.baseName} flexDirection="row">
            <Text color={statusColor(agent.status)}>◉ </Text>
            <Text weight={agent.baseName === handle ? 'bold' : 'regular'}>{agent.name}</Text>
            <Text dimColor> [{agent.tool}] </Text>
            <Text color={statusColor(agent.status)}>{agent.status}</Text>
            <Text dimColor> {age(agent.statusAgeSeconds)}</Text>
            {agent.unread > 0 && <Text color="warning"> ✉ {agent.unread}</Text>}
            {agent.statusContext !== '' && (
              <Box flexShrink={1}>
                <Text dimColor wrap="truncate-end">
                  {' '}{agent.statusContext}
                </Text>
              </Box>
            )}
            {agent.baseName === handle && <Text dimColor> ← you</Text>}
          </Box>
        ))}
        {more > 0 && <Text dimColor>+{more} more</Text>}
      </Box>
    )
  })
}
