<img width="2012" height="782" alt="kanflash-banner" src="https://github.com/user-attachments/assets/e7c25445-8e3d-4575-94ab-a7a5d12bed03" />




# KanFlash

A local kanban board for your projects, editable by you (in the browser) and by your project's AI (through a CLI).
Everything lives in a single `board.json` file: no database, no external service.

## What it does

### For you

- **Board in the browser**: columns, drag & drop for cards and columns (cards float under the mouse while you drag), descriptions, checklists with progress bars, search. Styled after Windows 7 Aero glass with a game-UI feel.
- **Light agile, no team needed**: MoSCoW priorities on cards (must / should / could / won't), work-in-progress limits on columns, and `kanflash next` to pick the right card.
- **Your own wallpaper**: pick an image and crop it (screen, 16:9, 21:9, 4:3 or free ratio).
- **Live sync**: the page updates by itself when the AI changes the board, and the other way around.
- **Invisible to the project**: lives in a hidden `.kanflash/` folder that never reaches the project's remote, about 0.5 MB on disk, no `node_modules`.

### For your AI

- **Reads the board before working**: a session-start hook prints the board, and a one-line reminder keeps it in mind (sent when it changes, otherwise every 5th message).
- **Updates it as it goes**: `start`, `check`, `done`, `add`, `edit`, `move`... through a CLI with short outputs.
- **Picks what to do next**: `kanflash next` returns the highest-priority card in the first column, so you never have to answer "what's next?" again.
- **Respects your limits**: it refuses to move a card into a full column (WIP limit) unless it is told to force it.
- **Gets nudged when it forgets**: if a session leaves a card it started untouched, a `Stop` hook asks it once to update it (never loops, never interrupts other sessions, optional with `--no-stop`).
- **Any AI that reads an instructions file**: Claude Code gets hooks; for Codex, Cursor and others use `--file AGENTS.md`.

## Token savings

A board is memory the AI does not have to rebuild. Without one, every "what's next?" makes the AI reread git history and files; with one, it reads about 100 tokens.

### What KanFlash puts in the context

| Item | Size (about 4 bytes per token) |
| --- | --- |
| AI instructions, once per session | ~1.3 KB |
| Board at session start | ~0.2 KB with 4 cards, ~1.9 KB with 30; one line (~0.1 KB) when a session is resumed |
| Per-message reminder | ~0.15 KB on a small board, sent only when it changes or every 5th message |
| Description of the `varredor` subagent, once per session | ~0.2 KB |

Output is capped so a growing board stays cheap: 10 cards per column (3 in Done), titles of 80 characters and descriptions of 500, with `--all` and `--full` to see the rest. Measured on a test board with 30 cards and long descriptions, compared with the version before the caps:

| Output | Before | Now | Change |
| --- | --- | --- | --- |
| `list --json` | 46,325 bytes | 2,480 bytes | **-95%** |
| Board when a session is resumed | 2,546 bytes | 106 bytes | **-96%** |
| `show` / `next` (long description) | 1,673 bytes | 733 bytes | **-56%** |
| `show --json` | 1,982 bytes | 1,040 bytes | **-48%** |
| `list` / board at session start | 2,546 bytes | 1,887 bytes | **-26%** |

### Simulated effect on a whole project

Estimated total for a small project (120 messages, 25 tasks, 10 sessions), median of 20,000 simulated runs:

| How you work | Tokens | With KanFlash |
| --- | --- | --- |
| 1. Forget the next step, ask the AI every time | ~201k | **-63%** |
| 2. Review the next step with the AI every 5 messages | ~185k | **-60%** |
| 3. Never ask, no board | ~178k | **-58%** |
| 4. Use KanFlash and never ask | **~73k** | |

KanFlash itself costs about 38k of those 73k (roughly 320 tokens per message). The rest of the saving comes from cheaper "what's next?" answers (scenarios 1 and 2) and from less rework when the AI knows what is done and what is a priority (scenario 3).

**These are estimates from a simulation, not measurements.** It was run before the output caps and the per-session `Stop` hook, and has not been rerun. The sizes above are measured, but the benefits rest on assumptions: that rebuilding the project state without a board costs about 4k tokens (range 2k-9k), and that the AI goes in the wrong direction on about 25% of tasks without a board and about 6% with one. If the question costs less than ~1.5k tokens, scenario 1 breaks even, and in a tiny or one-session project the fixed overhead may not pay off. You can change every assumption in [`docs/cost-model.py`](docs/cost-model.py) and rerun it, or compare the `/cost` of the same task in a project with and without KanFlash.

## Install into a project

From the root of your project (Node 18+ required):

```bash
npx degit Felipe-Gomes-Amorim/KanFlash .kanflash
node .kanflash/scripts/setup.js
```

`setup`:

- uses the prebuilt site in `dist/` (no `npm install`, no `node_modules`: about 0.5 MB on disk);
- hides `.kanflash/` from the project's git using `.git/info/exclude` (a **local** rule, nothing is pushed to the project's remote);
- writes instructions for the AI to `CLAUDE.local.md` (also hidden), so it reviews the board before working and updates it afterwards;
- adds Claude Code hooks to `.claude/settings.local.json`: `SessionStart` (shows the board, or one line when a session is resumed), `UserPromptSubmit` (a one-line reminder with the card in progress and the next one, sent when that changes and otherwise every 5th message), `PostToolUse` on shell commands (silently records which cards each session starts and updates) and `Stop` (asks a session once to update a card it started and did not touch during the turn; sessions that started nothing are never interrupted).

Options: `--file AGENTS.md` (another instructions file, e.g. for Codex or Cursor), `--shared` (write to the tracked `AGENTS.md`/`CLAUDE.md` instead), `--no-hook` (no hooks at all), `--no-stop` (skip the `Stop` nudge and the `PostToolUse` hook that feeds it), `--no-agents` / `--agents` (see below), `--build` (force a rebuild).

`setup` also copies a small read-only subagent to `.claude/agents/varredor.md`: it runs on a cheaper model (Haiku) and can only read and search (`Read`, `Grep`, `Glob`), so broad searches stay out of your main context. A file of yours with that name is never overwritten; to customize the installed one, delete its `managed-by: kanflash` line. `--no-agents` removes it.

The options are remembered in `data/install.json`, so `update` respects them. To see or switch the hooks later:

```bash
node .kanflash/bin/kanflash.js hooks status
node .kanflash/bin/kanflash.js hooks off stop     # start, prompt, stop, or all if omitted
```

No `degit`? `git clone --depth 1 https://github.com/Felipe-Gomes-Amorim/KanFlash .kanflash && rm -rf .kanflash/.git` does the same.

## Update

```bash
node .kanflash/bin/kanflash.js update
```

This downloads the latest version over the installed one and refreshes the AI instructions. Your board (`data/board.json`) and background are kept. Restart the server afterwards if it was running.

## Use

```bash
node .kanflash/bin/kanflash.js serve --open     # opens the UI at http://localhost:4545
node .kanflash/bin/kanflash.js list             # show the board in the terminal
node .kanflash/bin/kanflash.js help             # every command
```

## How it works

| Part | Where | What it does |
| --- | --- | --- |
| Data | `data/board.json` | columns, cards, descriptions, checklists; a `rev` field and a short-lived lock prevent concurrent changes from overwriting each other |
| Core | `core/board.js` | all the operations; used by both the CLI and the server |
| CLI | `bin/kanflash.js` | the interface for the AI (and for you) |
| Server | `server/server.js` | serves the site, the API and real-time events |
| UI | `app/` (React + Vite) | drag cards and columns, descriptions, checklists |
| Instructions | `templates/instructions.md` | the rules your project's AI follows |

Each project gets its own `data/board.json` (and `data/background.jpg` if you set a background). To keep the board somewhere else, set `KANFLASH_BOARD=/path/to/board.json`.

## Cost guard (optional, for all your projects)

A separate user-level hook that warns you, without blocking, when a session is getting expensive: the context is above 150k tokens, or it is above 100k and you were away longer than the prompt cache lasts. It warns at most once per session for each reason and suggests `/compact` or `/clear`.

```bash
node .kanflash/scripts/setup-global.js --dry-run     # see what it would change
node .kanflash/scripts/setup-global.js               # install into ~/.claude (settings.json is backed up first)
node .kanflash/scripts/setup-global.js --uninstall
```

It only adds its own `UserPromptSubmit` hook; your other hooks and status line are untouched. Settings (environment variables): `KANFLASH_GUARD_CTX` (150000), `KANFLASH_GUARD_IDLE_CTX` (100000) and `KANFLASH_GUARD_IDLE_MIN`. Without the last one, the cache lifetime comes from Claude Code's `promptCacheTtl`, else from what the session transcript shows was cached (5 minutes or 1 hour), else 5 minutes. The guard reads the session transcript, whose format Anthropic does not document, so a future Claude Code version may silence it.

## Development

```bash
npm install
npm run build                  # dist/ is committed: rebuild and commit it after UI changes
npm start                      # serve on :4545
npm test                       # node:test, always on temporary boards
npm run dev                    # Vite with hot reload (run the server in another terminal)
```

## License

[MIT](LICENSE)
