import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage, Timer } from 'claude-code'

import type { WindowMin } from '../types'

/**
 * The prompt cache's time to live and the context window's fill, as a line
 * above the prompt:
 *
 *   cache: 42m ▮▮▮▮▮▮▮▮▮▮▮▮          context: 168.2k / 1M (17%)  [ Compact ]
 *
 * The engine does not expose the cache's expiry, so it is timed from here: every
 * response in the main conversation refreshes the cache, and the entry then
 * lives for the window its tokens were written with (1 hour or 5 minutes).
 * Which window that is comes from the transcript, where each response's usage
 * records `ephemeral_1h_input_tokens` and `ephemeral_5m_input_tokens`.
 *
 * - Hidden until the session's first response; a resumed session picks up from
 *   the last response in its transcript.
 * - The number and bar are green from full down to a quarter of the window
 *   (60 to 15 minutes), yellow down to a twelfth (15 to 5), red below that.
 * - Once expired it stays up as a red `0m` with an empty bar.
 * - The context figures are the status line's, as of the last response: green
 *   under half the window, yellow from half, red above 80%. Where the line is
 *   too narrow for them they shorten to `168.2k (17%)`, then go.
 */

const MINUTE = 60_000
const TICK = 15_000
/** Enough of the transcript's end to hold the last response's usage row. */
const TAIL_BYTES = 400_000

const touchedAt = atom({ plugin: 'cache-ttl', key: 'touchedAt' } as const, null)
const windowMin = atom({ plugin: 'cache-ttl', key: 'windowMin' } as const, 60)

type Gauge = { minutes: number; filled: number; cells: number; color: 'success' | 'warning' | 'error' }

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

type Fill = { full: string; short: string; color: Gauge['color'] }

/** 1000000 -> "1M", 1500000 -> "1.5M", 200000 -> "200k" */
function windowSize(tokens: number): string {
  const [size, unit] = tokens >= 1_000_000 ? [tokens / 1_000_000, 'M'] : [tokens / 1000, 'k']
  return `${Number(size.toFixed(1))}${unit}`
}

/** The context figures, or undefined before a response has reported any. */
function fill(context: SessionContextUsage | undefined): Fill | undefined {
  if (context?.tokens === undefined || !(context.window > 0)) return undefined
  const percent = context.percent ?? Math.round((context.tokens / context.window) * 100)
  const used = `${(context.tokens / 1000).toFixed(1)}k`
  return {
    full: `${used} / ${windowSize(context.window)} (${percent}%)`,
    short: `${used} (${percent}%)`,
    color: percent > 80 ? 'error' : percent >= 50 ? 'warning' : 'success',
  }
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
  return isTerminal ? '\u25AE'.repeat(count) : Array(count).fill('\u2588').join(THIN_SPACE)
}

const THIN_SPACE = '\u2009'

const CACHE_LABEL = 'cache: '
const CONTEXT_LABEL = 'context: '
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
    return next(e)
  })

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

  // The context's fill moved: draw the new figures.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('context')) $.ui.invalidate('ui.render')
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const at = await read($, touchedAt)
    if (e.props.hasSurvey || at === null) {
      return next(e)
    }

    const window = await read($, windowMin)
    const leftMs = at + window * MINUTE - (await $.clock.now())
    const { minutes, filled, cells, color } = gauge(leftMs, window)
    const { Box, Button, Text } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    // The space between the last filled cell and the first empty one.
    const seam = !isTerminal && filled > 0 && filled < cells ? THIN_SPACE : ''

    const usage = await $.session.usage().catch(() => undefined)
    const context = fill(usage?.context)
    // What the line has left for the context figures, beside the cache's part
    // and the button.
    const room =
      e.props.bodyColumns - (CACHE_LABEL.length + `${minutes}m `.length + cells) - BUTTON_CELLS - 2 * GAP
    const figures =
      context === undefined
        ? undefined
        : CONTEXT_LABEL.length + context.full.length <= room
          ? context.full
          : CONTEXT_LABEL.length + context.short.length <= room
            ? context.short
            : undefined

    const compact = async () => {
      try {
        $.ui.toast('Compacting the conversation…')
        const result = await $.session.compact()
        if (result.skip !== undefined) {
          $.ui.toast(`Not compacted: ${result.skip}`)
          return
        }
        // A plugin's own call passes its own `session.compact` hook by.
        await touch($)
        if (result.tokensBefore !== undefined && result.tokensAfter !== undefined) {
          const k = (tokens: number) => `${Math.round(tokens / 1000)}k`
          $.ui.toast(`Compacted: ${k(result.tokensBefore)} → ${k(result.tokensAfter)} tokens`)
        } else {
          $.ui.toast('Compacted')
        }
      } catch {
        $.ui.toast('Compact is available once the current turn finishes')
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
              <Text dimColor>{CONTEXT_LABEL}</Text>
              <Text color={context.color}>{figures}</Text>
            </Box>
          ) : null}
          <Button key="compact" label="Compact" onPress={compact} />
        </Box>
      </Box>
    )
  })
}
