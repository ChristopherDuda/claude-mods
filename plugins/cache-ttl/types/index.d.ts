/** How long a cache entry lives, in minutes: the 1-hour or the 5-minute cache. */
export type WindowMin = 60 | 5

/** The session's auto-compaction, as the context breakdown reports it. */
export type AutoCompact = {
  isEnabled: boolean
  /** The token count at which it runs; null when it is off or the engine names none. */
  threshold: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'cache-ttl': {
      /**
       * The fallback timer, for an engine that reports no `promptCache`: when the
       * main conversation's cache was last refreshed (`$.clock.now()` ms); null
       * before the first response.
       */
      touchedAt: number | null
      /** The fallback timer's window, read off the transcript. */
      windowMin: WindowMin
      /** Null until the first reading. */
      autoCompact: AutoCompact | null
    }
  }
}
