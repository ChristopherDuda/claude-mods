import type { On, RenderElement, TurnStepInput, TurnStepResult } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'

const OPUS = 'claude-opus-5-5'
const SONNET = 'claude-sonnet-5-5'
const SWITCH = 'Switch to Sonnet 5.5'
const STAY = 'Stay on Opus 5.5'

type Rig = { models: string[]; asks: string[] }

/**
 * Stands in for the engine beneath the plugin: records the model of each
 * request, and answers the confirmation dialog with `answer` (a label, or
 * 'dismiss' to reject it as a dismissed dialog does).
 */
function rig(on: On, answer: string = SWITCH): Rig {
  const seen: Rig = { models: [], asks: [] }
  on('classic.UserPromptSubmit', async () => ({}) as never)
  on('prompt.attachment', async (_$, e) => ({ text: e.text }))
  // $.ui.ask is an AskUserQuestion tool call; answer it as the dialog would.
  on('tool.call', async (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      const question = (e as unknown as { questions: { question: string }[] }).questions[0]?.question ?? ''
      seen.asks.push(question)
      if (answer === 'dismiss') return { deny: 'The user dismissed the question.' } as never
      return { result: { questions: [], answers: { [question]: answer } } } as never
    }
    return { result: 'User approved the plan' } as never
  })
  on('turn.step', async function* (_$, e) {
    seen.models.push(e.model)
    const result: TurnStepResult = {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: null,
    }
    return result
  })
  return seen
}

async function step($: Engine, model: string, agentId?: string): Promise<void> {
  const input: TurnStepInput = { turnId: 't1', index: 0, model, messageCount: 1, ...(agentId ? { agentId } : {}) }
  for await (const _ of $.turn.step(input)) {
    // drain
  }
}

async function prompt($: Engine, mode: string): Promise<void> {
  await $.classic.UserPromptSubmit({ prompt: 'hi', permission_mode: mode } as never)
}

test('before plan mode is used, requests go to Sonnet and nothing is asked', async ($, on) => {
  const r = rig(on)
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(SONNET)
  await step($, OPUS, 'agent-1')
  expect(r.models.at(-1)).toBe(SONNET)
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(SONNET)
  expect(r.asks.length).toBe(0)
})

test('a session on Opus plans on Opus and asks only once the plan is over', async ($, on) => {
  const r = rig(on, SWITCH)
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(SONNET)
  await prompt($, 'plan')
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(OPUS)
  expect(r.asks.length).toBe(0)
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.asks.length).toBe(1)
  expect(r.models.at(-1)).toBe(SONNET)
})

test('/opusplan stay keeps Opus before any plan, and /opusplan says which model is answering', async ($, on) => {
  const r = rig(on)
  await prompt($, 'default')
  expect(JSON.stringify(await $.command.run({ command: 'opusplan', args: '' } as never))).toContain(
    'executing on Sonnet 5.5; plan mode will use Opus 5.5',
  )
  await $.command.run({ command: 'opusplan', args: 'stay' } as never)
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(OPUS)
  expect(r.asks.length).toBe(0)
})

test(
  'with "Use the execute model before planning" off, requests are left alone until the first plan',
  { options: { executeBeforePlan: false } },
  async ($, on) => {
    const r = rig(on)
    await prompt($, 'default')
    await step($, OPUS)
    expect(r.models.at(-1)).toBe(OPUS)
    await step($, SONNET)
    expect(r.models.at(-1)).toBe(SONNET)
    expect(r.asks.length).toBe(0)
    expect(JSON.stringify(await $.command.run({ command: 'opusplan', args: '' } as never))).toContain(
      'waiting for plan mode',
    )
  },
)

test('in plan mode, requests go to Opus, subagents included, with no question', async ($, on) => {
  const r = rig(on)
  await prompt($, 'plan')
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(OPUS)
  await step($, SONNET, 'agent-1')
  expect(r.models.at(-1)).toBe(OPUS)
  expect(r.asks.length).toBe(0)
})

test('when plan mode ends it asks, and switching to Sonnet holds without asking again', async ($, on) => {
  const r = rig(on, SWITCH)
  await prompt($, 'plan')
  await step($, OPUS)
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.asks.length).toBe(1)
  expect(r.asks[0]).toContain('Sonnet 5.5')
  expect(r.models.at(-1)).toBe(SONNET)
  await step($, OPUS)
  await step($, OPUS, 'agent-1')
  expect(r.models.at(-1)).toBe(SONNET)
  expect(r.asks.length).toBe(1)
})

test('answering "Stay on Opus" keeps Opus for the rest of the plan, asked once', async ($, on) => {
  const r = rig(on, STAY)
  await prompt($, 'plan')
  await prompt($, 'default')
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(OPUS)
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(OPUS)
  expect(r.asks.length).toBe(1)
})

test('a dismissed dialog keeps Opus: nothing switches unasked', async ($, on) => {
  const r = rig(on, 'dismiss')
  await prompt($, 'plan')
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(OPUS)
  expect(r.asks.length).toBe(1)
})

test('planning again forgets the answer and asks again at the next exit', async ($, on) => {
  const r = rig(on, SWITCH)
  await prompt($, 'plan')
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.asks.length).toBe(1)
  await prompt($, 'plan')
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(OPUS)
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.asks.length).toBe(2)
  expect(r.models.at(-1)).toBe(SONNET)
})

test('an approved plan (ExitPlanMode) asks before the next request in the same turn', async ($, on) => {
  const r = rig(on, SWITCH)
  await prompt($, 'plan')
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(OPUS)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)
  expect(r.asks.length).toBe(0)
  await step($, OPUS)
  expect(r.asks.length).toBe(1)
  expect(r.models.at(-1)).toBe(SONNET)
})

test('the plan-mode reminder and exit note drive the same transitions', async ($, on) => {
  const r = rig(on, SWITCH)
  await $.prompt.attachment({
    type: 'plan_mode',
    text: 'plan mode',
    origin: { kind: 'engine' },
    detail: { reminder: 'full', planFilePath: '/p.md', hasPlan: false },
  } as never)
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(OPUS)
  await $.prompt.attachment({
    type: 'plan_mode_exit',
    text: 'exited',
    origin: { kind: 'engine' },
    detail: { planFilePath: '/p.md', hasPlan: true },
  } as never)
  await step($, OPUS)
  expect(r.asks.length).toBe(1)
  expect(r.models.at(-1)).toBe(SONNET)
})

test('models it does not manage are left alone (Haiku subagent, safety fallback)', async ($, on) => {
  const r = rig(on)
  await prompt($, 'plan')
  await step($, 'claude-haiku-5-5', 'explore-1')
  expect(r.models.at(-1)).toBe('claude-haiku-5-5')
  await step($, 'claude-opus-4-8')
  expect(r.models.at(-1)).toBe('claude-opus-4-8')
  await prompt($, 'default')
  await step($, 'claude-haiku-5-5', 'explore-1')
  expect(r.models.at(-1)).toBe('claude-haiku-5-5')
  expect(r.asks.length).toBe(0)
})

test('with "Ask before switching" off, it switches to Sonnet without asking', { options: { confirmSwitch: false } }, async ($, on) => {
  const r = rig(on)
  await prompt($, 'plan')
  await prompt($, 'default')
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(SONNET)
  expect(r.asks.length).toBe(0)
})

test('/opusplan off stops routing; /opusplan stay and switch override the answer', async ($, on) => {
  const r = rig(on, STAY)
  await prompt($, 'plan')
  await prompt($, 'default')
  await step($, SONNET)
  expect(r.models.at(-1)).toBe(OPUS)
  const switched = await $.command.run({ command: 'opusplan', args: 'switch' } as never)
  expect(JSON.stringify(switched)).toContain('Sonnet 5.5')
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(SONNET)
  await $.command.run({ command: 'opusplan', args: 'off' } as never)
  await step($, OPUS)
  expect(r.models.at(-1)).toBe(OPUS)
})

test('the footer says which model is answering, on terminal and desktop', async ($, on) => {
  rig(on)
  // Stand-in for the engine's footer: draws the labels it is handed.
  on('ui.render', { component: 'SessionMode' }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, e.props.modes.join(' & ')) as RenderElement
  })
  const draw = async (surface: 'terminal' | 'desktop') =>
    JSON.stringify(await $.ui.render({ component: 'SessionMode', surface, props: { modes: [] } } as never))

  for (const surface of ['terminal', 'desktop'] as const) {
    expect(await draw(surface)).not.toContain('Opus')
  }
  await prompt($, 'plan')
  for (const surface of ['terminal', 'desktop'] as const) {
    expect(await draw(surface)).toContain('Opus 5.5 · planning')
  }
  await prompt($, 'default')
  expect(await draw('terminal')).toContain('plan done · switch pending')
})
