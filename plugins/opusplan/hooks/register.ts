import type { EngineInterface, Register } from 'claude-code'

/**
 * opusplan as a mod, with a confirmation before it leaves the plan model.
 *
 * - Plan mode on: every request (main conversation and subagents) goes to the
 *   plan model.
 * - Plan mode ends: before the next request goes out, a dialog asks whether to
 *   switch to the execute model or stay on the plan model. The answer holds
 *   until plan mode is entered again. Dismissing the dialog, or no one being
 *   there to ask (a `-p` run), keeps the plan model: nothing switches unasked.
 * - Before plan mode has been used in a session, requests go to the execute
 *   model, unasked: there is no plan to carry out yet, so nothing to confirm.
 *   So a session whose model is the plan model plans on it and does the rest
 *   on the execute model, as the built-in alias does. With "Use the execute
 *   model before planning" off, those requests are left alone instead.
 *
 * - With "Switch guidance" on, the dialog says what the switch costs: the
 *   conversation is cached per model, so the execute model reads none of it
 *   on its first request and pays to write it all again. The dialog gives the
 *   number of steps after which the cheaper model has earned that back, in
 *   dollars for a session billed by the token, and beside the plan's limits
 *   for one on a subscription. Plan mode's reminder also asks the model to end
 *   its plan with an estimate of the steps, the figure to hold against it.
 *
 * Only requests already headed for the plan or execute model are rerouted. A
 * subagent pinned to another model (Explore on Haiku, say) and an automatic
 * safety fallback (Opus 4.8, Sonnet 5, ...) pass through unchanged.
 */

type Choice = 'undecided' | 'switch' | 'stay'

let planModel = 'claude-opus-5-5'
let executeModel = 'claude-sonnet-5-5'
let shouldConfirm = true
let shouldExecuteFirst = true
let shouldGuide = true
let isEnabled = true
let isPlanning = false
let hasPlanned = false
let choice: Choice = 'undecided'
let pending: Promise<void> | undefined

function normalize(model: string): string {
  return model.replace(/\[1m\]$/i, '').toLowerCase()
}

/** claude-sonnet-5-5 -> "Sonnet 5.5" */
function modelName(model: string): string {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/i.exec(model)
  if (!m || !m[1]) return model
  const family = m[1].charAt(0).toUpperCase() + m[1].slice(1)
  return m[3] ? `${family} ${m[2]}.${m[3]}` : `${family} ${m[2]}`
}

/** List prices in US dollars per million tokens. */
type Price = { input: number; output: number; cacheRead: number }

const PRICES: Record<string, Price> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
}

/** A write to the 1-hour cache costs twice the input price. */
const CACHE_WRITE = 2
/** One step of tool-using work, in tokens: what the model writes, and what the step adds to the conversation. */
const STEP = { output: 1000, added: 3000 }

type BreakEven = { usd: number; steps: number }

/**
 * What switching a conversation of `contextTokens` to the execute model costs
 * at once, and how many steps of work there earn it back; undefined for a
 * model with no price here, or when the execute model is no cheaper.
 *
 * The cost: the execute model writes the conversation to its own cache where
 * the plan model would have read it from the one it has. The saving, per step:
 * the step's output and what it adds to the cache, at the price difference.
 */
function breakEven(contextTokens: number): BreakEven | undefined {
  const plan = PRICES[normalize(planModel)]
  const execute = PRICES[normalize(executeModel)]
  if (!plan || !execute) return undefined
  const usd = (contextTokens * (CACHE_WRITE * execute.input - plan.cacheRead)) / 1e6
  const perStep =
    (STEP.output * (plan.output - execute.output) + STEP.added * CACHE_WRITE * (plan.input - execute.input)) / 1e6
  if (!(usd > 0) || !(perStep > 0)) return undefined
  const steps = Math.ceil(usd / perStep)
  // An estimate from an assumed step: not worth more than the nearest five.
  return { usd, steps: steps < 20 ? steps : Math.round(steps / 5) * 5 }
}

const LIMIT_NAMES: Record<string, string> = { five_hour: '5-hour', seven_day: 'weekly' }

/**
 * A sentence or two for the dialog on what the switch costs this session, or
 * '' with nothing to go on (no response yet, a model with no price here).
 *
 * A session on a subscription reports its plan's limit windows; one billed by
 * the token reports none. The first is told the steps and how much of each
 * limit is used, the dollar figures meaning nothing to it; the second the cost.
 */
async function guidance($: EngineInterface): Promise<string> {
  const usage = await $.session.usage().catch(() => undefined)
  const tokens = usage?.context.tokens
  if (usage === undefined || tokens === undefined) return ''
  const cost = breakEven(tokens)
  if (!cost) return ''

  const size = `${Math.round(tokens / 1000)}k tokens`
  const limits = usage.rateLimits.filter(limit => limit.kind in LIMIT_NAMES)
  if (limits.length === 0) {
    return ` The conversation is ${size}: switching costs about $${cost.usd.toFixed(2)} now and pays off after about ${cost.steps} steps.`
  }
  const used = limits.map(limit => `${LIMIT_NAMES[limit.kind]} ${Math.round(limit.percentUsed)}%`).join(', ')
  return (
    ` The conversation is ${size}: switching re-sends it once, which pays off after about ${cost.steps} steps` +
    ` (estimated from API prices; your plan's limits may weigh the models differently). Limits used: ${used}.`
  )
}

/** Added to plan mode's reminder, so a plan ends with the figure the dialog's is held against. */
const ESTIMATE_NOTE =
  '\n\nEnd your plan with one line of the form "Estimated steps: N", where N is your best estimate of how many ' +
  'tool calls carrying out the plan will take, counting reads, edits, commands and likely fixes.'

function isManaged(model: string): boolean {
  const m = normalize(model)
  return m === normalize(planModel) || m === normalize(executeModel)
}

/** The model execution runs on once plan mode is over, given the answer so far. */
function executionModel(): string {
  return shouldConfirm && choice === 'stay' ? planModel : executeModel
}

function label(): string {
  if (!isEnabled) return 'opusplan off'
  if (isPlanning) return `${modelName(planModel)} · planning`
  if (!hasPlanned && !shouldExecuteFirst) return ''
  if (hasPlanned && shouldConfirm && choice === 'undecided') return 'plan done · switch pending'
  return `${modelName(executionModel())} · executing`
}

function setPlanning($: EngineInterface, value: boolean): void {
  if (value === isPlanning) return
  isPlanning = value
  if (value) {
    hasPlanned = true
    choice = 'undecided'
  }
  $.ui.invalidate('ui.render')
}

async function runAsk($: EngineInterface): Promise<void> {
  const switchLabel = `Switch to ${modelName(executeModel)}`
  const stayLabel = `Stay on ${modelName(planModel)}`
  let answer = ''
  try {
    answer = await $.ui.ask(
      `Plan mode is over. Switch from ${modelName(planModel)} to ${modelName(executeModel)} to carry it out?${shouldGuide ? await guidance($) : ''}`,
      { header: 'opusplan', options: [switchLabel, stayLabel] },
    )
  } catch {
    // Dismissed, or nobody to ask: stay on the plan model.
  }
  choice = answer === switchLabel ? 'switch' : 'stay'
  pending = undefined
  $.ui.invalidate('ui.render')
}

/** Asks once per plan; requests that arrive while the dialog is open wait for it. */
async function confirmSwitch($: EngineInterface): Promise<void> {
  if (choice !== 'undecided') return
  if (!pending) pending = runAsk($)
  await pending
}

export const register: Register = (on, options) => {
  if (typeof options.planModel === 'string' && options.planModel) planModel = options.planModel
  if (typeof options.executeModel === 'string' && options.executeModel) executeModel = options.executeModel
  if (typeof options.confirmSwitch === 'boolean') shouldConfirm = options.confirmSwitch
  if (typeof options.executeBeforePlan === 'boolean') shouldExecuteFirst = options.executeBeforePlan
  if (typeof options.switchGuidance === 'boolean') shouldGuide = options.switchGuidance

  // --- Where plan mode is read from ---------------------------------------

  // Authoritative at the start of every prompt (covers Shift+Tab mode changes).
  on('classic.UserPromptSubmit', async ($, e, next) => {
    if (typeof e.permission_mode === 'string') setPlanning($, e.permission_mode === 'plan')
    return next(e)
  }).catch(($, e, next) => next(e))

  // The engine's own plan-mode reminders and transition notes.
  on('prompt.attachment', async ($, e, next) => {
    if (e.type === 'plan_mode' || e.type === 'plan_mode_reentry') setPlanning($, true)
    else if (e.type === 'plan_mode_exit') setPlanning($, false)
    const result = await next(e)
    // The whole reminder, not the one line that restates it between two.
    const isFull = e.type === 'plan_mode_reentry' || (e.type === 'plan_mode' && e.detail?.reminder !== 'sparse')
    if (!shouldGuide || !shouldConfirm || !isFull || result.text === null) return result
    return { ...result, text: result.text + ESTIMATE_NOTE }
  })

  // Entering or leaving plan mode mid-turn: after an approved plan the same
  // turn carries on, so the question comes before its next request.
  on('tool.call', { tool: ['EnterPlanMode', 'ExitPlanMode'] }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny === undefined && result.isError !== true) {
      setPlanning($, e.tool === 'EnterPlanMode')
    }
    return result
  }).catch(($, e, next) => next(e))

  // --- Routing -------------------------------------------------------------

  on('turn.step', async function* ($, e, next) {
    if (!isEnabled || !isManaged(e.model)) return yield* next(e)

    let target = planModel
    if (!isPlanning) {
      // Plan mode has not been used yet: nothing to confirm, and the session's
      // model is left alone unless the execute model is to do this work too.
      if (!hasPlanned && !shouldExecuteFirst) return yield* next(e)
      if (hasPlanned && shouldConfirm) await confirmSwitch($)
      target = executionModel()
    }

    if (normalize(e.model) === normalize(target)) return yield* next(e)
    return yield* next({ ...e, model: target })
  })

  // --- Indicator: beside the spinner, and in the prompt footer -------------

  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    const text = label()
    if (!text) return next(e)
    return next({ ...e, props: { ...e.props, suffix: ` · ${text}${e.props.suffix}` } })
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const text = label()
    if (!text) return next(e)
    return next({ ...e, props: { ...e.props, modes: [...e.props.modes, text] } })
  })

  // --- /opusplan [on|off|switch|stay] --------------------------------------

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'opusplan',
      description: 'Show opusplan state; on|off toggles it, switch|stay overrides the answer for this plan',
      argumentHint: '[on|off|switch|stay]',
    })
    return next(e)
  })

  on('command.run', { command: 'opusplan' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'on') isEnabled = true
    else if (arg === 'off') isEnabled = false
    else if (arg === 'switch' || arg === 'stay') choice = arg
    $.ui.invalidate('ui.render')
    const state = !isEnabled
      ? 'off'
      : isPlanning
        ? `planning on ${modelName(planModel)}`
        : !hasPlanned && !shouldExecuteFirst
          ? 'waiting for plan mode; requests are untouched until then'
          : !hasPlanned
            ? `executing on ${modelName(executionModel())}; plan mode will use ${modelName(planModel)}`
            : choice === 'undecided' && shouldConfirm
              ? `plan finished; will ask before switching to ${modelName(executeModel)}`
              : `executing on ${modelName(executionModel())}`
    // The engine heads a command's output with its name: none of our own.
    return { text: `${state.charAt(0).toUpperCase()}${state.slice(1)}.` }
  }).catch(() => ({ text: 'The command failed.' }))
}
