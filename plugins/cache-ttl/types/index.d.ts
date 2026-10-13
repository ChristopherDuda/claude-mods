/** How long a cache entry lives, in minutes: the 1-hour or the 5-minute cache. */
export type WindowMin = 60 | 5

declare module 'claude-code' {
  interface PluginState {
    'cache-ttl': {
      /** When the main conversation's cache was last refreshed (`$.clock.now()` ms); null before the first response. */
      touchedAt: number | null
      windowMin: WindowMin
    }
  }
}
