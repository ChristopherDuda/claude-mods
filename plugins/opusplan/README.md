# opusplan mod for Claude Code

Plan with **Opus**, execute with **Sonnet**, in every Claude Code surface that runs mods, including the
**Claude Desktop app's Code tab**, where `/model opusplan` currently fails with *"Unsupported model"*.

Unlike the built-in `opusplan` alias, this mod **asks before it leaves Opus**: when plan mode ends, you
choose whether to switch to Sonnet or stay on Opus.

---

## Contents

- [How it works](#how-it-works)
  - [Starting plan mode](#starting-plan-mode)
  - [Is the switch worth it?](#is-the-switch-worth-it)
- [Requirements](#requirements)
- [Before you install: trust](#before-you-install-trust)
- [Install from GitHub](#install-from-github)
- [Install from a local folder](#install-from-a-local-folder)
- [Check that it's working](#check-that-its-working)
- [Commands](#commands)
- [Options](#options)
- [Update and uninstall](#update-and-uninstall)
- [Cloud sessions](#cloud-sessions)
- [Limitations](#limitations)
- [Development](#development)

---

## How it works

A Claude Code **mod** is a plugin made of TypeScript event handlers that run inside Claude Code. This mod
hooks the event Claude Code raises just before every model request (`turn.step`) and changes which model
that request goes to, based on whether you're in plan mode.

### What happens when

| Situation | What the mod does |
| --- | --- |
| Plan mode not used yet this session | Nothing. Requests go to whatever the model picker says, so with the picker on Opus you work on Opus until a plan ends. (To use Sonnet from the start instead, turn on the `executeBeforePlan` [option](#options).) |
| Plan mode is on | Every request, including subagents', goes to **Opus 5.5**. No question asked. |
| Plan mode ends (plan approved, or Shift+Tab out) | Before the next request goes out, a dialog asks: **Switch to Sonnet 5.5** or **Stay on Opus 5.5**. |
| You answered | The answer holds until you enter plan mode again. The next time plan mode ends, it asks again. |
| You dismissed the dialog, or nobody could be asked (`claude -p`) | Stays on Opus. **Nothing switches without your consent.** |

### Starting plan mode

The mod does nothing until you use plan mode, so it helps to know what plan mode is and how to turn it on.

**Plan mode and auto mode are settings of the same control.** Claude Code has one mode selector, and a session
is in exactly one mode at a time:

| Mode | What Claude may do |
| --- | --- |
| Default (ask) | Works, and asks you before editing files or running commands. |
| Accept edits | Edits files without asking; still asks before running commands. |
| Auto | Works without asking; a safety check reviews risky actions. |
| **Plan** | **Reads and researches only. Changes nothing, and ends by proposing a plan for you to approve.** |

So they do different jobs, as the names suggest: the first three set how much Claude asks before acting, and
plan mode stops it acting at all until you've agreed to a plan. But because they share one selector, **a
session in auto mode is not in plan mode**, and a session that stays in auto mode never triggers this mod.

**To start plan mode:**

- **Desktop app:** choose **Plan** in the mode selector next to the message box, then send your prompt.
- **Terminal:** press **Shift+Tab** until the footer shows plan mode, then send your prompt. To start a session
  already in plan mode, run `claude --permission-mode plan`.
- **Every session:** set `"permissions": { "defaultMode": "plan" }` in your Claude Code settings to make plan
  mode the starting mode.
- **Ask for it:** Claude can enter plan mode itself when you say something like "plan this before changing
  anything". It doesn't do this reliably unprompted, so use the selector when you want to be sure.

**To leave plan mode:** approve the plan Claude presents. Claude Code then asks how you want to carry it out
and moves the session to a working mode. Changing the selector away from Plan yourself also ends it. Either
way, this is the moment the mod asks whether to switch to Sonnet.

A typical session with the mod:

1. Pick **Plan** and describe the task. The spinner shows `Opus 5.5 · planning`.
2. Read the plan, including its `Estimated steps: N` line, and approve it.
3. Answer the mod's question: **Switch to Sonnet 5.5** or **Stay on Opus 5.5**.
4. Claude carries out the plan in the working mode you chose (auto, for example).
5. For the next piece of work that needs thinking through, pick **Plan** again.

### Is the switch worth it?

Switching isn't free. The conversation is cached per model, so the first request on Sonnet can't read Opus's
cache and pays to write the whole conversation again. Sonnet then saves a little on every step. Whether that
pays off depends on how big the conversation is and how much work follows.

The dialog does the arithmetic for you, using the size of the conversation at that moment:

| Session | What the dialog adds |
| --- | --- |
| Billed by the token (API key) | `The conversation is 180k tokens: switching costs about $0.68 now and pays off after about 30 steps.` |
| On a subscription plan | `The conversation is 180k tokens: switching re-sends it once, which pays off after about 30 steps (estimated from API prices; your plan's limits may weigh the models differently). Limits used: 5-hour 42%, weekly 18%.` |

To give you something to compare that number with, the mod also adds one line to Claude Code's plan-mode
reminder, asking Claude to end each plan with `Estimated steps: N`. If the plan's estimate is well above the
dialog's figure, switch; if it's well below, stay on Opus.

Both figures are rough:

- A "step" is assumed to be one tool call that writes about 1,000 tokens and adds about 3,000 to the
  conversation. Steps that write a lot of code save more.
- Prices are list prices built into the mod, for Opus 5.5, Opus 5, Sonnet 5.5 and Sonnet 5, with the 1-hour
  cache. For any other model the dialog asks its plain question.
- The mod tells a subscription from token billing by whether the session reports plan limits. It doesn't know
  how your plan weighs Opus against Sonnet, so on a subscription the step count is a guide, not a measurement.
- Claude's own step estimate is a guess, and tends to run low when tests fail or something unexpected turns up.

Turn all of this off with the `switchGuidance` [option](#options).

### How it knows you're in plan mode

The mod reads plan mode from three places, so it reacts whether you, Claude, or a reminder changes it:

1. **The permission mode sent with each prompt.** This catches Shift+Tab mode changes.
2. **Claude Code's own plan-mode reminder and exit notes**, injected into the conversation.
3. **The `EnterPlanMode` / `ExitPlanMode` tool calls.** When you approve a plan, Claude keeps working in the
   same turn, so the question appears before that turn's next request.

### What it leaves alone

The mod only reroutes requests that are already headed to the plan model or the execute model. It never
touches:

- **Subagents pinned to another model**, such as Explore on Haiku.
- **Automatic safety fallbacks** (for example, Opus 4.8 or Sonnet 5 taking over a flagged request).
- **Background requests** on other models.

### What you see

In the terminal and the Desktop Code tab, the prompt footer and the spinner show which model is answering:

- `Opus 5.5 · planning`
- `plan done · switch pending`
- `Sonnet 5.5 · executing` (or `Opus 5.5 · executing` if you chose to stay)

The footer stays blank until you first use plan mode in a session.

---

## Requirements

| Where you use Claude Code | Minimum version | How to check |
| --- | --- | --- |
| Terminal (`claude`) | **2.1.287** | `claude --version` |
| Desktop app, Code tab (local sessions) | **2.1.286** (bundled with the app) | Run `/status` in a local Code-tab session and read the **Claude Code** row |
| One-command GitHub install (below) | **2.1.292** | `claude --version` |

Mods don't run in the Desktop app's **WSL** sessions. For cloud sessions, see [Cloud sessions](#cloud-sessions).

---

## Before you install: trust

A mod runs **with your permissions and is not sandboxed**. It can read files, run processes, and see your
prompts. Only install it from someone you trust, and read the code first. It's one file of about 180 lines:
[`hooks/register.ts`](hooks/register.ts).

To list every event the mod hooks and every Claude Code API it calls, without running it:

```bash
claude plugin validate ~/claude-mods/plugins/opusplan
```

This mod hooks only plan-mode signals, model requests, two footer/spinner drawings and its own `/opusplan`
command. It calls only `$.command.register`, `$.ui.ask` (the switch question) and `$.ui.invalidate` (redraw).
It makes no network requests and reads no files.

---

## Install from GitHub

> Replace `OWNER` with the GitHub account that hosts the `claude-mods` repository.

This mod lives in the `claude-mods` repository, which is a plugin marketplace: the repo root's
`.claude-plugin/marketplace.json` lists every mod in its `plugins/` folder. Installing from it installs only the mods
you name.

**Run these in your macOS Terminal**, not in the Desktop app's prompt box. The Desktop Code tab doesn't accept
typed `/plugin marketplace …` commands. Your terminal and the Desktop app's local sessions share the same
settings, so a terminal install works in both.

### One command (Claude Code 2.1.292 or later)

```bash
claude plugin install opusplan --marketplace OWNER/claude-mods
```

This adds the `claude-mods` marketplace and installs this mod in one step. Other mods in the repo are
available to install, but nothing else is installed.

### Two commands (any version that runs mods)

```bash
claude plugin marketplace add OWNER/claude-mods
claude plugin install opusplan@claude-mods
```

### Private repository

A private repo works the same way for anyone you've given read access. Claude Code clones it with your
existing git credentials and never prompts for a password, so sign in first, for example:

```bash
gh auth login
```

### After installing

Start a new session (terminal or Desktop Code tab), or run `/reload-plugins` in an open terminal session. Then
[check that it's working](#check-that-its-working).

You may see this message after installing. It's expected:

```
5 userConfig options not yet set — run /plugin configure opusplan@claude-mods in Claude Code, or pass --config KEY=VALUE.
```

It means you haven't saved your own values for the five [options](#options), so the mod uses their defaults:
Opus 5.5, Sonnet 5.5, ask before switching, leave requests alone before the first plan, and show switch guidance. No action is needed.

---

## Install from a local folder

Use this when you have the files on disk: a zip someone sent you, or a clone of this repo.

### 1. Put the repository somewhere permanent

The marketplace points at this folder, so the mod stops loading if you move or delete it.

```bash
# Either clone it:
git clone https://github.com/OWNER/claude-mods.git ~/claude-mods
# Or unzip a copy so the files land in ~/claude-mods
```

Check the layout. The repo root's `.claude-plugin/marketplace.json` must be **directly** inside `~/claude-mods`,
not one folder deeper (unzipping into a folder of the same name is the usual mistake):

```
~/claude-mods/
├── .claude-plugin/
│   └── marketplace.json        ← the marketplace: lists every mod
└── plugins/
    └── opusplan/               ← this mod
        ├── .claude-plugin/
        │   └── plugin.json
        ├── hooks/
        │   ├── hooks.json
        │   └── register.ts
        ├── tests/
        │   └── opusplan.test.ts
        └── README.md
```

> `.claude-plugin` starts with a dot, so Finder hides it. Press **Cmd+Shift+.** to show hidden files, or run
> `ls -a ~/claude-mods`.

### 2. Add the repository as a marketplace and install

In **Terminal**:

```bash
claude plugin marketplace add ~/claude-mods
claude plugin install opusplan@claude-mods
claude plugin list
```

`claude plugin list` should show `opusplan@claude-mods` as enabled. Start a new session to load it.

> If `marketplace add` says `claude-mods` already exists, for example after an earlier attempt, run
> `claude plugin marketplace remove claude-mods` and repeat step 2.

### Try it for one session without installing

To load the mod for a single terminal session (handy before you commit to installing):

```bash
claude --plugin-dir ~/claude-mods/plugins/opusplan
```

---

## Check that it's working

The quickest check is to run **`/opusplan`** in a session. The command only exists while the mod is loaded, so
any reply confirms it's loaded and running:

| Reply | Meaning |
| --- | --- |
| `opusplan: Waiting for plan mode; requests are untouched until then.` | Loaded and on. Plan mode not used yet. |
| `opusplan: Executing on Sonnet 5.5; plan mode will use Opus 5.5.` | Loaded and on, with `executeBeforePlan` on. Plan mode not used yet; routing to Sonnet. |
| `opusplan: Planning on Opus 5.5.` | Routing to Opus. |
| `opusplan: Plan finished; will ask before switching to Sonnet 5.5.` | The question appears before the next request. |
| `opusplan: Executing on Sonnet 5.5.` | Routing to Sonnet. |
| `opusplan: Off.` | Loaded, but turned off for this session. |
| *Command not recognized* | The mod didn't load. See below. |

Other checks:

- **Terminal:** run `/plugin`. A line under the tabs reads `1 mod active · opusplan`, and the **Errors** tab
  explains any load failure.
- **Shell:** run `claude plugin list` to confirm it's installed and enabled. This doesn't confirm that a
  particular session loaded it.

If it doesn't load, check your version against [Requirements](#requirements) first.

---

## Commands

| Command | What it does |
| --- | --- |
| `/opusplan` | Show the current state |
| `/opusplan switch` | Use Sonnet for the rest of this plan's execution (for a changed mind, or after dismissing the question) |
| `/opusplan stay` | Use Opus for the rest of this plan's execution |
| `/opusplan off` | Stop rerouting for this session |
| `/opusplan on` | Resume rerouting |

You don't need to turn the mod on. It starts **on** in every new session. `off`, `on`, `switch` and `stay`
last only for the current session.

---

## Options

Set these with `/plugin configure opusplan@claude-mods` in a terminal session (in the Desktop app:
**+ › Plugins › Manage plugins**), or at install time with `--config KEY=VALUE`.

| Option | Default | Meaning |
| --- | --- | --- |
| `confirmSwitch` | `true` | Ask before switching when plan mode ends. Set `false` to switch automatically, like the built-in alias. |
| `executeBeforePlan` | `false` | Set `true` to send requests to the execute model before plan mode has been used in a session, with no question, like the built-in alias. By default they stay on the model you picked until a plan ends. |
| `switchGuidance` | `true` | Show the break-even estimate in the switch dialog, and ask Claude to end each plan with a step estimate. See [Is the switch worth it?](#is-the-switch-worth-it) |
| `planModel` | `claude-opus-5-5` | Model ID used while planning |
| `executeModel` | `claude-sonnet-5-5` | Model ID used for execution |

Example:

```bash
claude plugin install opusplan@claude-mods --config confirmSwitch=false
```

---

## Update and uninstall

### Update

| Installed from | How to update |
| --- | --- |
| GitHub | `claude plugin update opusplan@claude-mods`, or turn on **auto-update** for the marketplace in the **Marketplaces** tab of `/plugin` |
| Local folder | Replace the files in `~/claude-mods` (or `git pull`), then run `claude plugin marketplace update claude-mods` and `claude plugin update opusplan@claude-mods` |

Then start a new session, or run `/reload-plugins`.

> Maintainers: bump `version` in `.claude-plugin/plugin.json` with each change, so installs see the update.

### Disable or uninstall

```bash
claude plugin disable opusplan@claude-mods     # keep it installed, stop loading it
claude plugin uninstall opusplan@claude-mods   # remove it
claude plugin marketplace remove claude-mods   # forget the marketplace (uninstalls every mod installed from it)
```

---

## Cloud sessions

Cloud sessions (claude.ai/code, or cloud sessions started from the Desktop app) run on a fresh VM. They
**don't** load plugins installed on your computer, or plugins enabled in a repository's `.claude/settings.json`.

To load the mod there, configure your **cloud environment**:

- **Setup script:**
  ```bash
  git clone --depth 1 https://github.com/OWNER/claude-mods.git /opt/claude-mods
  ```
- **Environment variables:**
  ```
  CLAUDE_CODE_PLUGIN_DIRS=/opt/claude-mods/plugins/opusplan
  ```

In a cloud session the routing and `/opusplan` work, but nothing the mod draws appears. There's no footer or
spinner indicator, so use `/opusplan` to check state. This setup hasn't been tested end to end. If the switch
question doesn't appear, the mod treats that as "stay on Opus" and never switches without asking.

Try `/model opusplan` in a cloud session first. If the built-in alias works there, you don't need the mod in
the cloud.

---

## Limitations

- **The model picker doesn't change.** It keeps showing the model you selected. The footer and spinner show the
  model actually answering.
- **Switching costs a cache miss.** Each switch between Opus and Sonnet invalidates the prompt cache. The
  built-in `opusplan` alias pays the same cost. The dialog estimates when it pays off; see
  [Is the switch worth it?](#is-the-switch-worth-it)
- **Concurrent subagents.** If a subagent's request arrives while the switch question is open and you take
  longer than about 10 seconds to answer, that one request goes out unchanged (on Opus).
- **Model IDs are matched exactly.** If you select a model other than the plan or execute model, the mod leaves
  it alone. Update the [options](#options) when new model versions ship.
- **State is per session.** A new session starts fresh: routing on, plan mode not yet used.

---

## Development

```bash
# From plugins/opusplan:
claude plugin validate .   # check the manifest and module the way Claude Code loads them
claude plugin test .       # run tests/opusplan.test.ts against the real engine
claude --plugin-dir .      # load this working copy for one session; it reloads when you save
```

The mod API's TypeScript declarations are written next to the mod at `.claude-plugin/types/` the first time
Claude Code loads it. Don't commit that folder.

### Folder layout

Paths are relative to `plugins/opusplan/`.

| Path | Purpose |
| --- | --- |
| `.claude-plugin/plugin.json` | Plugin manifest: name, version, options |
| `hooks/hooks.json` | Points Claude Code at the hooks module |
| `hooks/register.ts` | The mod |
| `tests/opusplan.test.ts` | Behavior tests (`claude plugin test`) |

The `claude-mods` marketplace entry for this mod is in the repo root's `.claude-plugin/marketplace.json`.
