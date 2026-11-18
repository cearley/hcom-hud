import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const SURFACES = ['terminal', 'desktop'] as const
const NUDGE_SETTLE_MS = 600

const ROSTER = [
  {
    name: 'fola',
    base_name: 'fola',
    status: 'listening',
    status_context: '',
    status_age_seconds: 200,
    unread_count: 0,
    tag: null,
    tool: 'claude',
  },
  {
    name: 'cool-novi',
    base_name: 'novi',
    status: 'active',
    status_context: 'tool:Bash',
    status_age_seconds: 3,
    unread_count: 2,
    tag: 'cool',
    tool: 'claude',
  },
]

const BAND = {
  plugin: 'hcom-hud',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 6 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'hcom-hud',
  component: 'Pane',
  requestId: 'hcom-roster',
  props: {
    title: 'hcom',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

type World = { runs: string[][]; fail: boolean }

/** Stands in for the engine: env, hcom on PATH, command and pane registration. */
function world(on: On, env: Record<string, string>, rows: unknown = ROSTER): World {
  const state: World = { runs: [], fail: false }
  on('env.get', (_, e) => ({ value: env[e.name] }))
  on('process.run', (_, e) => {
    state.runs.push([...e.argv])
    if (state.fail) {
      return { value: { exitCode: 1, stdout: '', stderr: 'boom', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    return {
      value: { exitCode: 0, stdout: JSON.stringify(rows), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('command.register', () => ({ value: { command: 'hcom' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return state
}

test('the band shows handle, status, context, unread and tag', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { HCOM_INSTANCE_NAME: 'novi', HCOM_MOD_COMMAND: '["/opt/hcom"]' })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  expect(w.runs[0]).toEqual(['/opt/hcom', 'list', '--json'])
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /^novi$/ }))?.text).toBe('novi')
    expect((await ui.find({ type: 'Text', text: /^active$/ }))?.text).toBe('active')
    expect((await ui.find({ type: 'Text', text: /tool:Bash/ }))?.text).toBe(' (tool:Bash)')
    expect((await ui.find({ type: 'Text', text: /✉/ }))?.text).toBe('✉ 2')
    expect((await ui.find({ type: 'Text', text: /#cool/ }))?.text).toBe(' · #cool')
    await ui.unmount()
  }
})

test('the band refreshes on its timer', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { HCOM_INSTANCE_NAME: 'novi' })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const first = w.runs.length
  await clock.advance(3000)

  expect(w.runs.length).toBe(first + 1)
  expect(w.runs[0]).toEqual(['hcom', 'list', '--json'])
})

test('a session without an hcom handle draws nothing and runs nothing', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, {})
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(10000)

  expect(w.runs.length).toBe(0)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})

test('repeated failures turn the band stale and back off, nudges included', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { HCOM_INSTANCE_NAME: 'novi' })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  w.fail = true
  await clock.advance(3000 * 3)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^\?$/ }))?.text).toBe('?')
  await ui.unmount()

  // Within the 60s pause neither ticks nor activity nudges spawn hcom.
  const failedRuns = w.runs.length
  for (let i = 0; i < 10; i++) {
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await clock.advance(5000)
  }
  expect(w.runs.length).toBe(failedRuns)

  // After the pause it tries again and recovers.
  w.fail = false
  await clock.advance(15000)
  const healed = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await healed.find({ type: 'Text', text: /^active$/ }))?.text).toBe('active')
  await healed.unmount()
})

test('a loaded copy that never saw session.start starts on first activity', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { HCOM_INSTANCE_NAME: 'novi' })
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(NUDGE_SETTLE_MS)
  expect(w.runs.length).toBeGreaterThan(0)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^novi$/ }))?.text).toBe('novi')
  await ui.unmount()
})

test('a print session stays off', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { HCOM_INSTANCE_NAME: 'novi' })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(10000)
  expect(w.runs.length).toBe(0)
})

test('the pane lists the roster with this agent first', async ($, on) => {
  const clock = mock.clock(on)
  world(on, { HCOM_INSTANCE_NAME: 'novi' })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /cool-novi/ }))?.text).toBe('cool-novi')
    expect((await ui.find({ type: 'Text', text: /^fola$/ }))?.text).toBe('fola')
    expect((await ui.find({ type: 'Text', text: /you/ }))?.text).toBe(' ← you')
    await ui.unmount()
  }
})
