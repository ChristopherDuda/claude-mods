import type { On, RenderElement, TurnStepInput, TurnStepResult } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

const MINUTE = 60_000
const START = Date.parse('2026-10-12T12:00:00.000Z')
const TRANSCRIPT = '/tmp/session.jsonl'

type Context = { tokens?: number; window: number; percent?: number }
type Rig = { compactions: number; transcript: string; toasts: string[]; context: Context }

/**
 * Stands in for the engine beneath the plugin: answers each model request with
 * a real response's usage, the classic hooks with nothing, `tail` with the
 * transcript the test set, `$.session.usage()` with the context the test set, a
 * compaction as done, and an empty band.
 */
function rig(on: On): Rig {
  const seen: Rig = { compactions: 0, transcript: '', toasts: [], context: { window: 1_000_000 } }
  on('classic.SessionStart', async () => ({}) as never)
  on('classic.Stop', async () => ({}) as never)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: seen.transcript, stderr: '' } }) as never)
  on('session.usage', async () => ({ value: { startedAt: 0, context: seen.context, rateLimits: [] } }) as never)
  on('ui.toast', async (_$, e) => {
    seen.toasts.push(String((e as { text?: unknown }).text ?? ''))
    return { value: undefined } as never
  })
  on('turn.step', async function* (_$, e) {
    const result: TurnStepResult = {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: {
        model: e.model,
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 100,
      },
    }
    return result
  })
  // /compact, run as the person typing it would run it.
  on('command.run', { command: 'compact' }, async () => {
    seen.compactions += 1
    return { text: 'Compacted' } as never
  })
  on('ui.log', async () => ({ value: undefined }) as never)
  on('session.compact', async (): Promise<any> => {
    return { messages: [{ role: 'user', text: 'summary', toolUses: [], toolResults: [] }], tokensBefore: 120_000, tokensAfter: 8_000 }
  })
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'nothing above the prompt') as RenderElement
  })
  return seen
}

/** One transcript row of a response that wrote `tokens` to the 1-hour or the 5-minute cache. */
function row(at: number, cache: '1h' | '5m', isSidechain = false): string {
  return JSON.stringify({
    type: 'assistant',
    isSidechain,
    timestamp: new Date(at).toISOString(),
    message: {
      usage: {
        cache_creation: {
          ephemeral_1h_input_tokens: cache === '1h' ? 100 : 0,
          ephemeral_5m_input_tokens: cache === '5m' ? 100 : 0,
        },
      },
    },
  })
}

async function step($: Engine, agentId?: string): Promise<void> {
  const input: TurnStepInput = {
    turnId: 't1',
    index: 0,
    model: 'claude-opus-5-5',
    messageCount: 1,
    ...(agentId ? { agentId } : {}),
  }
  for await (const _ of $.turn.step(input)) {
    // drain
  }
}

const PROPS = { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 80 }

function band($: Engine, surface: 'terminal' | 'desktop', bodyColumns = PROPS.bodyColumns) {
  const props = { ...PROPS, bodyColumns }
  return $.ui.mount({ plugin: 'cache-ttl', surface, component: 'AbovePrompt', props } as never)
}

type Figures = { text: string; color: unknown }

/** The context figures as drawn in a band `bodyColumns` wide, and the texts and buttons in order. */
async function context($: Engine, surface: 'terminal' | 'desktop' = 'terminal', bodyColumns?: number) {
  const ui = await band($, surface, bodyColumns)
  const label = await ui.find({ type: 'Text', text: 'context: ' })
  const figures = await ui.find({ type: 'Text', text: /%\)$/ })
  const drawn = JSON.stringify(await ui.drawn())
  await ui.unmount()
  const found: Figures | undefined = figures && { text: figures.text, color: figures.props.color }
  return { hasLabel: label !== undefined, figures: found, isLeftOfCompact: drawn.indexOf('%)') < drawn.indexOf('"Compact"') }
}

/** How many blocks a piece of the bar holds, whichever glyph the surface draws them with. */
function blockCount(text: string): number {
  return text.match(/[\u2588\u25AE]/g)?.length ?? 0
}

type Line = { minutes: string; color: unknown; filled: number; hasCompact: boolean }

async function line($: Engine, surface: 'terminal' | 'desktop' = 'terminal'): Promise<Line | undefined> {
  const ui = await band($, surface)
  // The line's texts in order: the label, the minutes, the bar's filled cells, its empty ones.
  const [, minutes, bar] = await ui.findAll({ type: 'Text' })
  const compact = await ui.find({ key: 'compact' })
  await ui.unmount()
  if (!minutes || !bar) return undefined
  return {
    minutes: minutes.text.trim(),
    color: minutes.props.color,
    filled: blockCount(bar.text),
    hasCompact: compact?.type === 'Button',
  }
}

test('nothing is drawn before the session has a response', async ($, on) => {
  rig(on)
  mock.clock(on, { now: START })
  expect(await line($)).toBeUndefined()
})

test('a response starts a full 60-minute bar, on terminal and desktop', async ($, on) => {
  rig(on)
  mock.clock(on, { now: START })
  await step($)
  for (const surface of ['terminal', 'desktop'] as const) {
    expect(await line($, surface)).toEqual({ minutes: '60m', color: 'success', filled: 12, hasCompact: true })
  }
})

test('the bar drops a cell every 5 minutes and the colors follow the minutes left', async ($, on) => {
  rig(on)
  const clock = mock.clock(on, { now: START })
  await step($)

  await clock.set(START + 4 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '56m', color: 'success', filled: 12 })
  await clock.set(START + 5 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '55m', color: 'success', filled: 11 })
  await clock.set(START + 45 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '15m', color: 'success', filled: 3 })
  await clock.set(START + 45 * MINUTE + 1)
  expect(await line($)).toMatchObject({ minutes: '15m', color: 'success', filled: 3 })
  await clock.set(START + 46 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '14m', color: 'warning', filled: 3 })
  await clock.set(START + 55 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '5m', color: 'warning', filled: 1 })
  await clock.set(START + 56 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '4m', color: 'error', filled: 1 })
  await clock.set(START + 3 * 60 * MINUTE)
  expect(await line($)).toEqual({ minutes: '0m', color: 'error', filled: 0, hasCompact: true })
})

test('filled and empty cells are the same glyph with a small space between, so the bar is to scale', async ($, on) => {
  rig(on)
  const clock = mock.clock(on, { now: START })
  await step($)
  await clock.set(START + 31 * MINUTE)

  const bar = async (surface: 'terminal' | 'desktop') => {
    const ui = await band($, surface)
    const [, minutes, filled, empty] = await ui.findAll({ type: 'Text' })
    await ui.unmount()
    expect(minutes?.text.trim()).toBe('29m')
    expect(filled?.props.color).toBe('success')
    expect(empty?.props).toEqual({ dimColor: true })
    return `${filled?.text}|${empty?.text}`
  }

  // A terminal's narrow glyph leaves the space inside each cell: 12 cells wide, as before.
  expect(await bar('terminal')).toBe('▮▮▮▮▮▮|▮▮▮▮▮▮')
  // Elsewhere, full blocks a thin space apart, across the seam too.
  const thin = '\u2009'
  const six = Array(6).fill('█').join(thin)
  expect(await bar('desktop')).toBe(`${six}${thin}|${six}`)

})

test('a full or an empty bar has no stray space at its ends', async ($, on) => {
  rig(on)
  const clock = mock.clock(on, { now: START })
  await step($)
  const twelve = Array(12).fill('█').join('\u2009')
  const bar = async () => {
    const ui = await band($, 'desktop')
    const [, , filled, empty] = await ui.findAll({ type: 'Text' })
    await ui.unmount()
    return `${filled?.text}|${empty?.text}`
  }

  expect(await bar()).toBe(`${twelve}|`)
  await clock.set(START + 61 * MINUTE)
  expect(await bar()).toBe(`|${twelve}`)
})

test('the next response refills it; a subagent response does not', async ($, on) => {
  rig(on)
  const clock = mock.clock(on, { now: START })
  await step($)
  await clock.set(START + 50 * MINUTE)
  await step($, 'explore-1')
  expect(await line($)).toMatchObject({ minutes: '10m', color: 'warning' })
  await step($)
  expect(await line($)).toMatchObject({ minutes: '60m', color: 'success', filled: 12 })
})

test('a session on the 5-minute cache gets a 5-minute bar', async ($, on) => {
  const r = rig(on)
  const clock = mock.clock(on, { now: START })
  await step($)
  r.transcript = [row(START - MINUTE, '1h'), row(START, '5m')].join('\n')
  await $.classic.Stop({ transcript_path: TRANSCRIPT, stop_hook_active: false } as never)
  expect(await line($)).toMatchObject({ minutes: '5m', color: 'success', filled: 5 })
  await clock.set(START + 4 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '1m', color: 'warning', filled: 1 })
  await clock.set(START + 5 * MINUTE)
  expect(await line($)).toMatchObject({ minutes: '0m', color: 'error', filled: 0 })
})

test('a resumed session picks up from its last main-thread response', async ($, on) => {
  const r = rig(on)
  mock.clock(on, { now: START })
  r.transcript = [
    '{"cut":"mid-row',
    row(START - 20 * MINUTE, '1h'),
    row(START - MINUTE, '5m', true),
    '',
  ].join('\n')
  await $.classic.SessionStart({ transcript_path: TRANSCRIPT, source: 'resume' } as never)
  expect(await line($)).toMatchObject({ minutes: '40m', color: 'success', filled: 8 })
})

test('Compact runs /compact and refills the bar', async ($, on) => {
  const r = rig(on)
  const clock = mock.clock(on, { now: START })
  await step($)
  await clock.set(START + 58 * MINUTE)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await band($, surface)
    await ui.press({ key: 'compact' })
    await ui.unmount()
  }
  expect(r.compactions).toBe(2)
  expect(r.toasts.at(-1)).toBe('Compacting the conversation…')
  expect(await line($)).toMatchObject({ minutes: '60m', color: 'success', filled: 12 })
})

test('mid-turn, Compact says it will run once the turn finishes', async ($, on) => {
  const r = rig(on)
  mock.clock(on, { now: START })
  await step($)
  const props = { ...PROPS, isWorking: true }
  const ui = await $.ui.mount({ plugin: 'cache-ttl', surface: 'desktop', component: 'AbovePrompt', props } as never)
  await ui.press({ key: 'compact' })
  await ui.unmount()
  expect(r.toasts[0]).toBe('Compact will run once the current turn finishes')
  expect(r.compactions).toBe(1)
})

test('the context figures sit left of Compact, on terminal and desktop', async ($, on) => {
  const r = rig(on)
  mock.clock(on, { now: START })
  await step($)
  expect((await context($)).hasLabel).toBe(false)

  r.context = { tokens: 168_200, window: 1_000_000, percent: 17 }
  for (const surface of ['terminal', 'desktop'] as const) {
    expect(await context($, surface)).toEqual({
      hasLabel: true,
      figures: { text: '168.2k / 1M (17%)', color: 'success' },
      isLeftOfCompact: true,
    })
  }
  // The cache's part is as it was.
  expect(await line($)).toEqual({ minutes: '60m', color: 'success', filled: 12, hasCompact: true })
})

test('the window is in k below a million, and the colors follow the percent used', async ($, on) => {
  const r = rig(on)
  mock.clock(on, { now: START })
  await step($)

  r.context = { tokens: 84_500, window: 200_000, percent: 42 }
  expect((await context($)).figures).toEqual({ text: '84.5k / 200k (42%)', color: 'success' })
  r.context = { tokens: 100_000, window: 200_000, percent: 50 }
  expect((await context($)).figures).toEqual({ text: '100.0k / 200k (50%)', color: 'warning' })
  r.context = { tokens: 160_000, window: 200_000, percent: 80 }
  expect((await context($)).figures).toEqual({ text: '160.0k / 200k (80%)', color: 'warning' })
  r.context = { tokens: 810_000, window: 1_000_000 }
  expect((await context($)).figures).toEqual({ text: '810.0k / 1M (81%)', color: 'error' })
})

test('a narrow line shortens the context figures, then drops them', async ($, on) => {
  const r = rig(on)
  mock.clock(on, { now: START })
  await step($)
  r.context = { tokens: 168_200, window: 1_000_000, percent: 17 }

  // cache: 60m + 12 cells is 23, the button 11, two gaps 4: 38 beside the figures.
  expect((await context($, 'terminal', 38 + 26)).figures?.text).toBe('168.2k / 1M (17%)')
  expect((await context($, 'terminal', 38 + 25)).figures?.text).toBe('168.2k (17%)')
  expect((await context($, 'terminal', 38 + 21)).figures?.text).toBe('168.2k (17%)')
  const dropped = await context($, 'terminal', 38 + 20)
  expect(dropped).toMatchObject({ hasLabel: false, figures: undefined })
  expect(await line($)).toMatchObject({ minutes: '60m', hasCompact: true })
})
