<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="Agent Swarm" width="520">
  </picture>
</p>

# Agent Swarm — an Orca plugin

[![CI](https://github.com/DaNussi/agent-visualization-orca-plugin/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/DaNussi/agent-visualization-orca-plugin/actions/workflows/ci.yml)

A live, Gource-style view of every agent working in Orca. Your repository is drawn as a
force-directed tree; each running agent is a glowing orb that flies to the files it touches, with
a beam per tool call coloured by what it does:

| colour | op | from |
| --- | --- | --- |
| blue | read | `Read`, `cat`/`sed`/`head`… in shell |
| amber | edit | `Edit`, `MultiEdit`, Codex `apply_patch` updates |
| green | write | `Write`, new files in a patch, `>` redirects |
| red | delete | `rm`, `Delete File` in a patch |
| purple | search | `Grep`, `Glob`, `ls`/`find` |

## Modes

- **Live**: tool calls as they happen, plus the last hour already marked on the tree.
- **Replay**: plays back the recorded history (the last 2,500 calls) Gource style, skipping
  idle gaps; scrub, pause, and pick a speed from 1× to 64×.
- **Demo**: simulated agents on a made-up repo, so you can try it out.

Each **project** is a graph of its own, an island labelled with the project's name; islands are
packed side by side. A project's **worktrees** share its graph: files are merged by path relative
to the worktree, so `src/app.ts` in two worktrees is one node. Once a project has more than one
worktree, each touched file gets a ring coloured by the worktree(s) that touched it (split into
arcs when several did), and the legend under the project name lists them: hover an entry to
highlight that worktree's files and agents, click it to keep the highlight (Esc clears it).
Workspaces named without a project (`project › worktree`) are projects of their own.

Scope the view to **All projects**, **This workspace**, a single Orca **project** (◆, all its worktrees merged into one graph), or a single **worktree** (⑂) of a project; the menu groups each project's worktrees under it. **Layout: graph**
is a force simulation like Obsidian's graph view: drag a file or folder to pull it around, hover
one to highlight its links. **Layout: tree** is a tidy fixed layout, one balloon per project.
Folders that only hold one subfolder (`src/main/java/...`) show as a single node. Scroll to zoom,
drag the background to pan, double-click or **Fit** to return to auto-framing. Hover a file,
folder or agent for details.

**Follow an agent** by clicking its orb or its row in the agent list: the camera glides after it
and keeps it and the files it is working on in view, zooming out on the way when it heads somewhere
far. The followed agent has a dashed ring and a highlighted row; click it again, press Esc, click
the **Following …** chip, or drag the view to stop. Scrolling while following zooms in or out
without letting go. **Follow active** follows whichever agent is working, sticking with one for a
few seconds (longer while it stays busy) so the camera doesn't ping-pong; dragging the view or
**Fit** pauses it for 30 seconds. Both choices are remembered.

**Running tools and processes.** While an agent runs a tool, a spinning arc circles its orb and a
label under it says what it is running and for how long, e.g. `❯ Bash · npm test · 12s +1`. The
agent list shows the same with a spinner. Tools that run something rather than touch files orbit
the agent as satellites, coloured by kind: shell commands, web fetches and searches, subagents, and
MCP tools (see the legend). Commands started in the background orbit further out on a dashed ring
for 30 seconds, since the plugin can't see when they finish. Subagents are small orbs on a dashed
tether to the agent that started them. A call whose end never arrives stops counting as soon as
its agent moves on to its next turn.

**Reads and writes.** A read sends a blue ripple out from the file; edits, writes and deletes throw
off sparks. Files that have been changed keep a bright core, so they stand out from files that were
only read; the file tooltip counts both (`read 3× · changed 1×`). Shell commands are parsed per
file: in `cat a.ts | sort > b.ts` the agent reads `a.ts` (blue beam) and writes `b.ts` (green
beam), `>>` appends count as edits, `< file` as reads, and `sed -i` / `perl -pi` as edits. Beams
from a command start at its satellite rather than the orb, so you can see which command touched
which files.

## How it works

The worker (`src/worker.ts`) gathers tool calls from two sources and merges them by call id:

- **Orca's `agent.tool.before` / `agent.tool.after` hooks**, for agents running in Orca
  *terminals*. It records each call synchronously and returns nothing, so agents never wait on it.
- **Agent transcripts on disk** (`src/transcripts.ts`), for everything else, including Orca's
  chat sessions, which the hooks don't cover. It tails Claude Code transcripts in
  `~/.claude/projects` and Orca's per-account `claude-profiles/*/home/projects`, plus Codex
  rollouts in `~/.codex/sessions`, going back 24 hours. Only tool names, tool inputs, timestamps,
  `cwd` and session ids are used; message text is ignored.

Paths are resolved against `workspace.list` (an agent's `cwd` picks its workspace). Session titles
and running state come from `agent.listSessions` (`history:read`). The panel polls
`activity.since` every second, page by page. `tree.get` lists the workspace (`git ls-files`, else a
bounded walk) so the whole repo shows dimly before files are touched.
- `src/extract.ts` works out files and ops from tool inputs: Claude Code tools, Codex
  `apply_patch`/`shell`, and a best-effort parse of shell commands.
- `panel/` is an HTML canvas panel, plain ES modules with no dependencies:
  - `main.js`: wiring, data, controls, and the frame loop (it stops redrawing while the scene is at rest)
  - `scene.js`: the scene model (folders, files, agents, tool calls), with the modules below mixed in
  - `physics.js`: the graph view's force simulation and Barnes-Hut quadtree
  - `tree-layout.js`: the tree view's balloon layout and island packing
  - `camera.js`: auto-fit and following an agent
  - `render.js`: drawing
  - `palette.js`, `constants.js`: colours, file types and shared timings
  - `demo.js`: the simulated agents for Demo mode
- `test/panel.test.mjs` steps the scene headlessly: layouts, islands, worktrees, the follow camera, idling and drawing.
  Opening `panel/index.html` in a plain browser runs the demo.

Transcripts are read on this machine only: agents on SSH or WSL hosts are not shown yet.

## Develop

```sh
orca plugin dev watch . --check --shot ./.orca/shots --json   # load + hot reload
orca plugin test . --json                                      # unit tests
npx -p typescript tsc -p . --noEmit                            # type-check
orca plugin dev request . activity.history --data '{"limit":5}' --json
```

## Development

The npm tooling needs Node 22.15 or newer (`npm install` once). The plugin itself has no runtime
dependencies; `package.json` only holds dev tools.

| script | what it does |
| --- | --- |
| `npm run lint` / `lint:fix` | ESLint: typescript-eslint for `src/`, browser globals for `panel/` |
| `npm run format` / `format:check` | Prettier (no semicolons, single quotes, 160 columns) |
| `npm run typecheck` | `tsc --noEmit` against Orca's plugin typings |
| `npm test` | the worker tests in plain Node, without Orca (see `test/`) |
| `npm run validate` | checks `orca-plugin.json`: required fields, semver, entry files |
| `npm run check` | all of the above, as CI runs them |

`tsconfig.json` extends `.orca/types`, which Orca writes and Git ignores. Without Orca (CI),
`npm run typecheck` seeds it from the snapshot in `scripts/orca-types/`; refresh that snapshot
with `npm run types:update` after upgrading Orca. `npm test` swaps `orca/testing` for a small
stand-in (`test/orca-testing.mjs`); `orca plugin test .` still runs Orca's real test kit.

GitHub Actions:

- **CI** (`ci.yml`): lint, format check, type-check and manifest validation, plus the tests on
  Linux and Windows, for every push to `master` and every pull request.
- **Auto-format** (`autoformat.yml`): on pull requests from branches in this repository, runs
  `prettier --write` and `eslint --fix` and pushes a fix-up commit if anything changed.
- **CodeQL** (`codeql.yml`) and **Dependabot** (`.github/dependabot.yml`, npm and actions, weekly).
- **Release** (`release.yml`): pushing a tag `v<version>` runs CI, checks the tag matches the
  `version` in `orca-plugin.json`, zips the plugin (manifest, `src/` without tests, `panel/`,
  README) and publishes a GitHub release with generated notes. To release: bump `version` in
  `orca-plugin.json`, commit, then `git tag v0.2.0 && git push origin v0.2.0`.
