import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { WindowMin } from '../types'

/**
 * The prompt cache's time to live, as a line above the prompt:
 *
 *   cache: 42m █████████░░░                                      [ Compact ]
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

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const at = await read($, touchedAt)
    if (e.props.hasSurvey || at === null) {
      return next(e)
    }

    const window = await read($, windowMin)
    const leftMs = at + window * MINUTE - (await $.clock.now())
    const { minutes, filled, cells, color } = gauge(leftMs, window)
    const { Box, Button, Text } = $.ui.resolve(e)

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
          <Text dimColor>cache: </Text>
          <Text color={color}>{`${minutes}m `}</Text>
          <Text color={color}>{'█'.repeat(filled)}</Text>
          <Text dimColor>{'░'.repeat(cells - filled)}</Text>
        </Box>
        <Button key="compact" label="Compact" onPress={compact} />
      </Box>
    )
  })
}
