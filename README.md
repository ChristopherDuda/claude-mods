# claude-mods

A collection of Claude Code **mods and plugins**, published as a single plugin marketplace. Each mod lives in its own folder under `plugins/`. You install only the ones you want.

## Available mods

| Mod | What it does | Docs |
| --- | --- | --- |
| `cache-ttl` | Shows the time left on the session's prompt cache and how full the context window (or the auto-compact limit) is above the prompt, with a Compact button when auto-compact is off. | [plugins/cache-ttl](plugins/cache-ttl/README.md) |

---

## Before you install: trust

Mods run **with your permissions and are not sandboxed**. They can read files, run processes, and see your
prompts. Only install mods from people you trust, and read a mod's code before you install it. To list everything
a mod hooks and calls without running it:

```bash
claude plugin validate plugins/<mod-name>
```

## Requirements

- **Claude Code 2.1.287 or later** in the terminal (`claude --version`).
- **Desktop app:** its bundled Claude Code must be **2.1.286 or later**. Run `/status` in a local Code-tab session
  to check.
- The one-command install below needs **2.1.292 or later**.

Individual mods may need more. Check each mod's README.

---

## Install from GitHub

Run these in your **Terminal**. The Desktop app's Code tab doesn't accept typed `/plugin marketplace …`
commands, but it shares settings with the terminal, so anything you install here loads there too.

### One mod, one command (Claude Code 2.1.292 or later)

```bash
claude plugin install <mod-name> --marketplace ChristopherDuda/claude-mods
```

For example:

```bash
claude plugin install cache-ttl --marketplace ChristopherDuda/claude-mods
```

### Add the marketplace once, then install any mod

```bash
claude plugin marketplace add ChristopherDuda/claude-mods
claude plugin install cache-ttl@claude-mods
```

After the marketplace is added, every mod in it shows up in `/plugin` › **Discover** (terminal) and in the
Desktop app under **+ › Plugins › Add plugin**.

Start a new session after installing, or run `/reload-plugins` in an open terminal session.

---

## Install from a local folder

Use this if you have the repository on disk (a clone or a zip).

```bash
git clone https://github.com/ChristopherDuda/claude-mods.git ~/claude-mods   # or unzip so the files land in ~/claude-mods
claude plugin marketplace add ~/claude-mods
claude plugin install cache-ttl@claude-mods
claude plugin list
```

`~/claude-mods/.claude-plugin/marketplace.json` must sit directly inside `~/claude-mods`. Keep the folder where it
is: the marketplace points at it.

To try a mod for one session without installing it:

```bash
claude --plugin-dir ~/claude-mods/plugins/cache-ttl
```

---

## Update and remove

| Task | Command |
| --- | --- |
| Update one mod | `claude plugin update <mod-name>@claude-mods` |
| Refresh the list of mods (after new ones are added) | `claude plugin marketplace update claude-mods` |
| Update automatically | `/plugin` › **Marketplaces** › `claude-mods` › **Enable auto-update** |
| Disable a mod | `claude plugin disable <mod-name>@claude-mods` |
| Uninstall a mod | `claude plugin uninstall <mod-name>@claude-mods` |
| Remove the marketplace (uninstalls all its mods) | `claude plugin marketplace remove claude-mods` |

For a local-folder install, `git pull` (or replace the files) first, then run the update commands.

---

## Repository layout

```
claude-mods/
├── .claude-plugin/
│   └── marketplace.json      # the marketplace: one entry per mod
├── plugins/
│   └── cache-ttl/            # one folder per mod, each a complete plugin
│       ├── .claude-plugin/
│       │   └── plugin.json
│       ├── hooks/
│       │   ├── hooks.json
│       │   └── register.tsx
│       ├── tests/
│       │   └── cache-ttl.test.ts
│       ├── types/
│       │   └── index.d.ts    # only for a mod that keeps values in $.state
│       └── README.md
├── .gitignore
└── README.md
```

---

## Adding a new mod

1. **Create the folder** `plugins/<mod-name>/` with:
   - `.claude-plugin/plugin.json`: `name` (must match the folder), `version`, `description`, `author`
   - `hooks/hooks.json`: `{ "modules": ["./register.ts"] }`
   - `hooks/register.ts`: the mod (`export const register: Register = (on, options) => { … }`)
   - `tests/<mod-name>.test.ts` and a `README.md`

   The quickest way is to ask Claude Code: *"Make a mod that …"*. It writes the TypeScript, and you move the result
   into `plugins/<mod-name>/`.

2. **Add an entry** to `.claude-plugin/marketplace.json`:

   ```json
   {
     "name": "<mod-name>",
     "source": "./plugins/<mod-name>",
     "description": "One line on what it does"
   }
   ```

3. **Check it:**

   ```bash
   claude plugin validate .                    # the whole marketplace, including each mod's manifest
   claude plugin validate plugins/<mod-name>   # one mod's hooks module
   claude plugin test plugins/<mod-name>       # its tests
   ```

4. **Add a row** to the [Available mods](#available-mods) table, then commit on a branch and open a pull request
   (see [Changing the repository](#changing-the-repository)).

### Releasing a change to an existing mod

Bump `version` in that mod's `plugins/<mod-name>/.claude-plugin/plugin.json` with every change. Installs use the
version to tell that an update is available. Keep `version` out of the marketplace entry, so the two can't disagree.

---

## Changing the repository

Anyone can read and install from this repository. Only its collaborators can change it, and every change to
`main` goes through a pull request. A ruleset, [Protect main](https://github.com/ChristopherDuda/claude-mods/rules/29719809),
enforces this on the default branch:

| Rule | What it means |
| --- | --- |
| Require a pull request | No direct pushes to `main`. A pull request needs **1 approval** to merge, and an approval is dismissed when new commits are pushed to the pull request. |
| Block force pushes | `main`'s history can't be rewritten. |
| Restrict deletions | `main` can't be deleted. |

**Bypass:** repository admins (the owner) may bypass the rules, **through pull requests only**. The owner can
merge their own pull request without an approval (`gh pr merge <number> --admin`), but direct and force pushes
to `main` are blocked for everyone.

The usual flow:

```bash
git checkout -b <short-branch-name>
# make the change, bump the mod's version, run validate and test
git commit -am "<mod>: what changed"
git push -u origin <short-branch-name>
gh pr create --base main
```

Then ask the owner to review. Once the pull request is approved and merged, update your installed copy with
the commands under [Update and remove](#update-and-remove).

To change the ruleset: GitHub › the repository › **Settings › Rules › Rulesets › Protect main**.
