import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage, Timer } from 'claude-code'

import type { AutoCompact, WindowMin } from '../types'

/**
 * The prompt cache's time to live and the context window's fill, as a line
 * above the prompt:
 *
 *   cache: 42m ▮▮▮▮▮▮▮▮▮▮▮▮          context: 168.2K / 1M (17%)  [ Compact ]
 *   cache: 42m ▮▮▮▮▮▮▮▮▮▮▮▮                auto-compact: 142.8K / 400K (36%)
 *
 * The cache's expiry and lifetime (1 hour or 5 minutes) are the engine's own
 * (`promptCache`): each request of the main conversation moves them.
 *
 * Where the engine reports none (a release before it did, or a resumed session
 * before its first response) the cache is timed from here instead: every
 * response in the main conversation refreshes it, and the entry then lives for
 * the window its tokens were written with, read off the transcript, where each
 * response's usage records `ephemeral_1h_input_tokens` and
 * `ephemeral_5m_input_tokens`. A resumed session picks up from the last
 * response in its transcript.
 *
 * - Hidden until the session's first response (a resumed session's counts).
 * - The number and bar are green from full down to a quarter of the window
 *   (60 to 15 minutes), yellow down to a twelfth (15 to 5), red below that.
 * - Once expired it stays up as a red `0m` with an empty bar.
 * - The context figures are the status line's, as of the last response. With
 *   auto-compact off: against the model's window, green under half, yellow
 *   from half, red above 80%, beside a Compact button. With it on: against the
 *   auto-compact limit, green under 75%, yellow from 75%, red from 90%, and no
 *   button. Where the line is too narrow they shorten to `168.2K (17%)`, then go.
 */

const MINUTE = 60_000
const TICK = 15_000
/** Enough of the transcript's end to hold the last response's usage row. */
const TAIL_BYTES = 400_000

const touchedAt = atom({ plugin: 'cache-ttl', key: 'touchedAt' } as const, null)
const windowMin = atom({ plugin: 'cache-ttl', key: 'windowMin' } as const, 60)
const autoCompact = atom({ plugin: 'cache-ttl', key: 'autoCompact' } as const, null)

/**
 * `$.session.usage()`'s `promptCache`, as far as the line reads it. Spelled out
 * here, not imported, so the module still type-checks against a release that
 * has none.
 */
type PromptCache = { ttl: '1h' | '5m'; expiresAt?: number }

type Color = 'success' | 'warning' | 'error'
type Gauge = { minutes: number; filled: number; cells: number; color: Color }

/** Time left on the cache and its window: the engine's figures, else the fallback timer's. */
async function remaining(
  $: EngineInterface,
  cache: PromptCache | undefined,
): Promise<{ leftMs: number; window: WindowMin } | undefined> {
  const now = await $.clock.now()
  if (cache !== undefined) {
    return { window: cache.ttl === '1h' ? 60 : 5, leftMs: cache.expiresAt === undefined ? 0 : cache.expiresAt - now }
  }
  const at = await read($, touchedAt)
  if (at === null) return undefined
  const window = await read($, windowMin)
  return { window, leftMs: at + window * MINUTE - now }
}

/** The line's figures, `leftMs` before the entry lapses. */
function gauge(leftMs: number, window: WindowMin): Gauge {
  const minutes = Math.min(window, Math.max(0, Math.ceil(leftMs / MINUTE)))
  // One cell per 5 minutes of the 1-hour cache, per minute of the 5-minute one.
  const step = window === 60 ? 5 : 1
  const share = minutes / window
  return {
    minutes,
    filled: Math.ceil(minutes / step),
    cells: window / step,
    color: share >= 1 / 4 ? 'success' : share >= 1 / 12 ? 'warning' : 'error',
  }
}

type Fill = { label: string; full: string; short: string; color: Color }

/** 1000000 -> "1M", 1500000 -> "1.5M", 200000 -> "200K" */
function size(tokens: number): string {
  const [amount, unit] = tokens >= 1_000_000 ? [tokens / 1_000_000, 'M'] : [tokens / 1000, 'K']
  return `${Number(amount.toFixed(1))}${unit}`
}

/**
 * The context figures, or undefined before a response has reported any: against
 * the auto-compact limit when auto-compact is on, else the model's window.
 */
function fill(context: SessionContextUsage | undefined, auto: AutoCompact | null): Fill | undefined {
  if (context?.tokens === undefined || !(context.window > 0)) return undefined
  const used = `${(context.tokens / 1000).toFixed(1)}K`
  const limit = auto?.isEnabled ? auto.threshold : null
  if (limit !== null && limit > 0) {
    const percent = Math.round((context.tokens / limit) * 100)
    return {
      label: 'auto-compact: ',
      full: `${used} / ${size(limit)} (${percent}%)`,
      short: `${used} (${percent}%)`,
      color: percent >= 90 ? 'error' : percent >= 75 ? 'warning' : 'success',
    }
  }
  const percent = context.percent ?? Math.round((context.tokens / context.window) * 100)
  return {
    label: 'context: ',
    full: `${used} / ${size(context.window)} (${percent}%)`,
    short: `${used} (${percent}%)`,
    color: percent > 80 ? 'error' : percent >= 50 ? 'warning' : 'success',
  }
}

/** Reads whether auto-compact is on, and its limit, off the context breakdown. */
async function learnAutoCompact($: EngineInterface): Promise<void> {
  // `summary` estimates locally and sends no token-count requests.
  const breakdown = (await $.session.usage({ breakdown: 'summary' })).context.breakdown
  if (breakdown === undefined) return
  const found: AutoCompact = {
    isEnabled: breakdown.isAutoCompactEnabled,
    threshold: breakdown.autoCompactThreshold ?? null,
  }
  await update($, autoCompact, known =>
    known?.isEnabled === found.isEnabled && known.threshold === found.threshold ? known : found,
  )
}

/**
 * How a surface draws `count` cells of the bar, filled or empty: the same
 * glyph in another color, with a small space between one cell and the next.
 *
 * One glyph for both, since a surface that draws in a proportional font gives
 * `█` and `░` different widths, and a bar of both is then not to scale. There
 * the cells are full blocks a thin space apart. A terminal has no space
 * narrower than a cell, so its cell is a glyph narrower than the cell it is
 * drawn in, and the bar stays as many cells wide as it has blocks.
 */
function blocks(count: number, isTerminal: boolean): string {
  return isTerminal ? '▮'.repeat(count) : Array(count).fill('█').join(THIN_SPACE)
}

const THIN_SPACE = ' '

const CACHE_LABEL = 'cache: '
/** Cells between the line's parts. */
const GAP = 2
/** The terminal's `[ Compact ]`. */
const BUTTON_CELLS = 11

type LastResponse = { at: number | null; window: WindowMin | null }

/**
 * The main conversation's last response in a piece of transcript: when it was
 * written, and which cache the latest response that wrote any tokens used.
 */
function lastResponse(tail: string): LastResponse {
  const found: LastResponse = { at: null, window: null }
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line || !line.includes('"cache_creation"')) continue
    let row: any
    try {
      row = JSON.parse(line)
    } catch {
      // The tail's first line is cut mid-row.
      continue
    }
    if (row?.type !== 'assistant' || row.isSidechain === true) continue
    if (found.at === null) {
      const at = Date.parse(row.timestamp)
      if (!Number.isNaN(at)) found.at = at
    }
    const written = row.message?.usage?.cache_creation
    if (written?.ephemeral_1h_input_tokens > 0) found.window = 60
    else if (written?.ephemeral_5m_input_tokens > 0) found.window = 5
    if (found.window !== null) break
  }
  return found
}

/** Reads the window (and, with `restore`, the last response's time) off the transcript. */
async function sync($: EngineInterface, path: string, restore: boolean): Promise<void> {
  const { exitCode, stdout } = await $.process.run(['tail', '-c', String(TAIL_BYTES), path])
  if (exitCode !== 0) return
  const { at, window } = lastResponse(stdout)
  if (window !== null) await update($, windowMin, () => window)
  if (restore && at !== null) await update($, touchedAt, now => now ?? at)
}

async function touch($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  await update($, touchedAt, () => now)
}

export const register: Register = on => {
  let tick: Timer | undefined

  // The minutes move with the clock alone, so the line is redrawn on a timer.
  on('session.start', async ($, e, next) => {
    tick?.cancel()
    tick = $.clock.every(TICK, () => $.ui.invalidate('ui.render'))
    const result = await next(e)
    await learnAutoCompact($).catch(() => undefined)
    return result
  })

  // The fallback timer, for when the engine reports no `promptCache`.

  // A resumed session: pick up where its last response left the cache.
  on('classic.SessionStart', async ($, e, next) => {
    await sync($, e.transcript_path, true).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Every response of the main conversation refreshes its cache. A subagent's
  // requests have a prefix of their own and leave this one's clock alone.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (e.agentId === undefined && result.usage !== null) {
      await touch($).catch(() => undefined)
    }
    return result
  })

  // The turn's responses are in the transcript now: read which cache they wrote.
  on('classic.Stop', async ($, e, next) => {
    await sync($, e.transcript_path, false).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  // A compaction (/compact, or the engine's own) is a request over the cached
  // conversation too.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && result.skip === undefined) {
      await touch($).catch(() => undefined)
    }
    return result
  }).catch(($, e, next) => next(e))

  // A response moved the cache or the context's fill: draw the new figures.
  // The auto-compact limit follows the model, so it is read again with the fill.
  on('session.measure', async ($, e, next) => {
    // An older release names no `promptCache` unit.
    const changed: readonly string[] = e.changed
    if (changed.includes('context')) await learnAutoCompact($).catch(() => undefined)
    if (changed.includes('context') || changed.includes('promptCache')) $.ui.invalidate('ui.render')
    return next(e)
  })

  // Auto-compact switched on or off in /config.
  on('config.set', { key: 'autoCompact' }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny === undefined) await learnAutoCompact($).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const usage = await $.session.usage().catch(() => undefined)
    const left = await remaining($, (usage as { promptCache?: PromptCache } | undefined)?.promptCache)
    if (e.props.hasSurvey || left === undefined) {
      return next(e)
    }

    const { minutes, filled, cells, color } = gauge(left.leftMs, left.window)
    const { Box, Button, Text } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    // The space between the last filled cell and the first empty one.
    const seam = !isTerminal && filled > 0 && filled < cells ? THIN_SPACE : ''

    const auto = await read($, autoCompact)
    // The engine compacts by itself, so the button would only get in the way.
    const hasCompact = auto?.isEnabled !== true
    const context = fill(usage?.context, auto)
    // What the line has left for the context figures, beside the cache's part
    // and the button.
    const room =
      e.props.bodyColumns -
      (CACHE_LABEL.length + `${minutes}m `.length + cells) -
      GAP -
      (hasCompact ? BUTTON_CELLS + GAP : 0)
    const figures =
      context === undefined
        ? undefined
        : context.label.length + context.full.length <= room
          ? context.full
          : context.label.length + context.short.length <= room
            ? context.short
            : undefined

    const compact = async () => {
      // Run /compact itself, as if typed: queued until the session is idle, with
      // its own lines in the transcript.
      $.ui.toast(
        e.props.isWorking ? 'Compact will run once the current turn finishes' : 'Compacting the conversation…',
      )
      try {
        await $.command.run({ command: 'compact', args: '' })
        await touch($)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        $.ui.log(`cache-ttl: /compact failed: ${reason}`, { to: 'debug' })
        $.ui.toast(`Couldn't compact: ${reason}`)
      }
    }

    return (
      <Box width={e.props.bodyColumns} justifyContent="space-between">
        <Box>
          <Text dimColor>{CACHE_LABEL}</Text>
          <Text color={color}>{`${minutes}m `}</Text>
          <Text color={color}>{blocks(filled, isTerminal) + seam}</Text>
          <Text dimColor>{blocks(cells - filled, isTerminal)}</Text>
        </Box>
        <Box gap={GAP}>
          {context !== undefined && figures !== undefined ? (
            <Box>
              <Text dimColor>{context.label}</Text>
              <Text color={context.color}>{figures}</Text>
            </Box>
          ) : null}
          {hasCompact ? <Button key="compact" label="Compact" onPress={compact} /> : null}
        </Box>
      </Box>
    )
  })
}
