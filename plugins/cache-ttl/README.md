# cache-ttl mod for Claude Code

Shows how long the session's **prompt cache** has left, on one line just above the prompt, with a
**Compact** button at the far end:

```
cache: 42m █████████░░░                                              [ Compact ]
```

Once the cache expires, the next prompt re-sends the whole conversation at the full input price. The line
tells you how close that is, and the button lets you shrink the conversation first.

---

## What the line shows

| Part | Meaning |
| --- | --- |
| `cache:` | A fixed label. |
| `42m` | Minutes until the cache expires. |
| The bar | Time remaining. Full when the cache is refreshed, then one cell less every 5 minutes (12 cells for 60 minutes). |
| `Compact` | Compacts the conversation, the same as `/compact`. A toast reports the result. |

The minutes and the bar change color together:

| Minutes left | Color |
| --- | --- |
| 60 down to 15 | green |
| under 15, down to 5 | yellow |
| under 5 | red |

The line is hidden until the session's first response. Once the cache has expired it stays up as a red
`0m` with an empty bar.

## How the time is worked out

Claude Code doesn't tell mods when the cache expires, so this mod times it:

- **Every response in the main conversation refreshes the cache**, so the countdown restarts at each one
  (including each step of a long tool-using turn). Compacting restarts it too.
- **The length of the window is read from the session's transcript.** Each response records whether it
  wrote to the 1-hour or the 5-minute cache. The mod assumes 60 minutes until it has read one.
- **A resumed session** picks up from the time of the last response in its transcript.

On the 5-minute cache the bar has 5 cells, one per minute, and the colors keep the same proportions:
green down to 2 minutes, yellow at 1, red at 0.

## Install

```bash
claude plugin marketplace update claude-mods
claude plugin install cache-ttl@claude-mods
```

Then start a new session. See the [repository README](../../README.md) for installing from GitHub, updating
and uninstalling.

## Limitations

- The countdown is an estimate from timing, not a reading from the API. It can't see a cache entry that was
  evicted early, or a cache miss caused by something that changes the start of the prompt (switching model,
  for example).
- Subagents keep caches of their own, which the line doesn't track.
- The window is read with the `tail` command, so on Windows the mod always assumes 60 minutes.
- Compact can't run while a turn is in progress. A toast says so if you click it then.
- The line updates every 15 seconds.

## Development

```bash
claude plugin validate plugins/cache-ttl
claude plugin test plugins/cache-ttl
claude --plugin-dir plugins/cache-ttl     # try it for one session without installing
```
