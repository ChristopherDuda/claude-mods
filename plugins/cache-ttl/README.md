# cache-ttl mod for Claude Code

Shows how long the session's **prompt cache** has left and how full the **context window** is, on one line
just above the prompt. With auto-compact off, a **Compact** button sits at the far end:

```
cache: 42m ▮▮▮▮▮▮▮▮▮▮▮▮                  context: 168.2K / 1M (17%)  [ Compact ]
```

With auto-compact on, the figures are measured against the auto-compact limit instead, and the button is hidden:

```
cache: 42m ▮▮▮▮▮▮▮▮▮▮▮▮                        auto-compact: 142.8K / 400K (36%)
```

Once the cache expires, the next prompt re-sends the whole conversation at the full input price. The line
tells you how close that is, and how close the conversation is to being compacted.

---

## What the line shows

| Part | Meaning |
| --- | --- |
| `cache:` | A fixed label. |
| `42m` | Minutes until the cache expires. |
| The bar | Time remaining. Full when the cache is refreshed, then one cell less every 5 minutes (12 cells for 60 minutes). The cells used up stay on the bar in grey, and a small space separates one cell from the next. |
| `context: 168.2K / 1M (17%)` | Auto-compact off: tokens in the context as of the last response, the model's context window, and the percentage used. |
| `auto-compact: 142.8K / 400K (36%)` | Auto-compact on: tokens in the context, the token count at which Claude Code compacts the conversation by itself, and how far along that is. |
| `Compact` | Auto-compact off only. Runs `/compact`, exactly as if you typed it. Its output appears in the transcript. |

The minutes and the bar change color together:

| Minutes left | Color |
| --- | --- |
| 60 down to 15 | green |
| under 15, down to 5 | yellow |
| under 5 | red |

The context figures have colors of their own, by the percentage shown:

| `context:` (auto-compact off) | `auto-compact:` (on) | Color |
| --- | --- | --- |
| under 50% | under 75% | green |
| 50% to 80% | 75% to under 90% | yellow |
| over 80% | 90% and up | red |

With auto-compact on, red means the conversation will probably be compacted on the next turn or two. That
also rewrites the conversation, so the cache starts cold after it.

Sizes are written in millions from 1M up (`1M`) and in thousands below (`200K`). When the line is too narrow
to fit everything, the context figures shorten to `168.2K (17%)`, and disappear if even that doesn't fit.

Auto-compact is read from the session itself, so it reflects `/config`, settings, environment variables and
account limits alike. It's read again after every response and whenever you switch it in `/config`.

The line is hidden until the session's first response. Once the cache has expired it stays up as a red
`0m` with an empty bar.

## How the time is worked out

Claude Code 2.1.347 and later report the main conversation's prompt cache to mods: when it expires and
whether it lives for 1 hour or 5 minutes. Every request refreshes it, so the countdown restarts at each
response (including each step of a long tool-using turn) and after a compaction.

Where Claude Code doesn't report it (an older version, or a resumed session before its first response), the
mod times the cache itself:

- **Every response in the main conversation refreshes the cache**, so the countdown restarts at each one.
  Compacting restarts it too.
- **The length of the window is read from the session's transcript.** Each response records whether it
  wrote to the 1-hour or the 5-minute cache. The mod assumes 60 minutes until it has read one.
- **A resumed session** picks up from the time of the last response in its transcript, until its first
  response brings Claude Code's own figures.

On the 5-minute cache the bar has 5 cells, one per minute, and the colors keep the same proportions:
green down to 2 minutes, yellow at 1, red at 0.

## Requirements

Works on the versions the [repository README](../../README.md#requirements) lists. On **Claude Code 2.1.347
or later** (the version this was checked against) the countdown is Claude Code's own figure; on earlier
versions it's the mod's own timing, described above. Check with `claude --version` in the terminal, or
`/status` in a desktop Code-tab session; update the terminal with `claude update`.

## Install

```bash
claude plugin marketplace update claude-mods
claude plugin install cache-ttl@claude-mods
```

Then start a new session. See the [repository README](../../README.md) for installing from GitHub, updating
and uninstalling.

## Limitations

- Even Claude Code's own expiry can't see a cache entry the API evicted early. The mod's own timing also
  misses a cache miss caused by something that changes the start of the prompt (switching model, for
  example).
- Subagents keep caches of their own, which the line doesn't track.
- The mod's own timing reads the transcript with the `tail` command, so on Windows with an older Claude Code
  it always assumes 60 minutes.
- Clicked while Claude is working, Compact waits and runs `/compact` once the current turn finishes. A toast
  says so.
- The context figures are the ones the status line shows: the size of the last response's input. They don't
  move while you type, only when a response or a compaction comes back.
- The width check assumes the terminal's `[ Compact ]` button. Other surfaces draw the button differently, so
  the point at which the context figures shorten is approximate there.
- The line updates every 15 seconds.

## Development

```bash
claude plugin validate plugins/cache-ttl
claude plugin test plugins/cache-ttl
claude --plugin-dir plugins/cache-ttl     # try it for one session without installing
```
