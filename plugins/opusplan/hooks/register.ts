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
 * Only requests already headed for the plan or execute model are rerouted. A
 * subagent pinned to another model (Explore on Haiku, say) and an automatic
 * safety fallback (Opus 4.8, Sonnet 5, ...) pass through unchanged.
 */

type Choice = 'undecided' | 'switch' | 'stay'

let planModel = 'claude-opus-5-5'
let executeModel = 'claude-sonnet-5-5'
let shouldConfirm = true
let shouldExecuteFirst = true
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
      `Plan mode is over. Switch from ${modelName(planModel)} to ${modelName(executeModel)} to carry it out?`,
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
    return next(e)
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
    return { text: `opusplan: ${state}.` }
  }).catch(() => ({ text: 'opusplan: the command failed.' }))
}
