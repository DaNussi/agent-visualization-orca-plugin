<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="Agentscope" width="520">
  </picture>
</p>

# Agentscope — an Orca plugin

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

**Idle agents step aside.** An agent that is done or waiting for you, with nothing running, moves
after a few quiet seconds to a row above its project's title, so it doesn't cover the files others
are working on. It flies back down when it touches files again. Blocked agents stay where they are.
**Fit** frames everything in the space the agent list and legends leave free.

**Follow an agent** by clicking its orb or its row in the agent list: the camera glides after it
and keeps it and the files it is working on in view, zooming out on the way when it heads somewhere
far. The followed agent has a dashed ring and a highlighted row; click it again, press Esc, click
the **Following …** chip, or drag the view to stop. Scrolling while following zooms in or out
without letting go. **Follow active** follows whichever agent is working, sticking with one for a
few seconds (longer while it stays busy) so the camera doesn't ping-pong; dragging the view or
**Fit** pauses it for 30 seconds. Both choices are remembered.

**Open an agent's chat** with the **Open ↗** button on its row, or by double-clicking its orb. An
agent running in a terminal gets that terminal focused, even when only its session is known. Orca
gives plugins no way to open one of its chat sessions directly, so for those Agentscope shows the
workspace the chat belongs to. This needs the `workspace:write` permission.

**Running tools and processes.** While an agent runs a tool, a spinning arc circles its orb and a
label under it says what it is running and for how long, e.g. `❯ Bash · npm test · 12s +1`. The
agent list shows the same with a spinner. Tools that run something rather than touch files orbit
the agent as satellites, coloured by kind: shell commands, web fetches and searches, subagents, and
MCP tools (see the legend). Commands started in the background orbit further out on a dashed ring
for 30 seconds, since the plugin can't see when they finish. Subagents are small orbs on a dashed
tether to the agent that started them. A call whose end never arrives stops counting as soon as
its agent moves on to its next turn.

**Reads and writes.** A read sends a blue ripple out from the file; edits, writes and deletes throw
off sparks. Files that have been changed get a spike for every change, set into the dot from its rim,
clockwise from the top (amber for an edit, green for a write, up to six; zoom in to see them), so
they stand out from files that were only read and you can see how often each was changed; the file tooltip counts both (`read 3× · changed 1×`). Shell commands are parsed per
file: in `cat a.ts | sort > b.ts` the agent reads `a.ts` (blue beam) and writes `b.ts` (green
beam), `>>` appends count as edits, `< file` as reads, and `sed -i` / `perl -pi` as edits. Beams
from a command start at its satellite rather than the orb, so you can see which command touched
which files.

**Kubernetes.** `kubectl` and `helm` commands also touch cluster objects, and each cluster gets an
island of its own (⎈ and the context name): namespace › kind › object, coloured by kind. Reads
(`get`, `describe`, `logs`, `exec`, `port-forward`) are blue, changes (`apply`, `scale`, `rollout
restart`, `set image`, `label`, `drain`…) amber, `create` / `run` / `expose` green and `delete`
red; listing a whole kind (`kubectl get pods`) shows as a search on its folder. `apply -f` / `-k`
reads the manifests (or kustomization) to find the objects they declare, so one call beams to the
YAML files it read *and* the objects it changed. The context and namespace come from `--context`
/ `-n`, then `kubectl config use-context` earlier in the same command, then the current context in
your kubeconfig. Cluster-wide kinds (nodes, namespaces, CRDs…) sit under `(cluster)`. This is read
from the command text and local files only: the plugin never talks to a cluster.

**Orca.** What agents do to Orca itself through its CLI gets an island too, **◈ Orca**, grouped by
area: `worktrees` (`orca worktree create/rm/show`), `terminals` (`terminal send/read/wait`),
`agents` (`agent launch`, and messages sent to another agent with `orchestration send --to`),
`messages`, `tasks`, `gates` and `runs` (orchestration), `plugins` (`plugin dev reload`, `shot`,
`logs`, `install`…, named by plugin id, read from `orca-plugin.json` when the command names a
folder), `automations`, `repos`, `projects`, `browser` (`orca goto`, `click`, `screenshot`…, by site)
and `apps` (`orca computer …`, by app). Listings (`list`, `check`, `inbox`) show as a search on the
area. `orca file open <path>` counts as reading that file. `--help` calls touch nothing.

**Options.** The **⚙** button opens the options menu (Esc or a click outside closes it):

| option | default | what it does |
| --- | --- | --- |
| Untouched files | on | draws the rest of the repository dimly around the touched files |
| Ripples and sparks | on | reads ripple and changes throw sparks; off for a calmer view |
| Show Orca | on | draws the ◈ Orca island: what agents do to Orca through its CLI |
| Show clusters | on | draws Kubernetes clusters at all |
| one box per cluster | on | each cluster agents touched, with how many calls did; untick to hide just that one |

They are the plugin's own settings (`contributes.settings`), so Orca's Settings page shows them too,
and a change in either place applies to both. Hidden clusters are kept as a comma-separated list of
context names (`hiddenClusters`). Hiding only filters what is drawn: the calls stay recorded, so
ticking a cluster again brings back its history. The pop-out window reads and saves the same
options through the worker.

**Pop out** opens Agentscope in a window of its own, e.g. on a second screen. Orca can't detach a
plugin panel, so the worker serves the panel on `127.0.0.1` under a random token
(`src/popout.ts`) and the button opens that address in your default browser (Orca asks once
before opening it). The window shows the same live data with Orca's theme colours and keeps all
controls, **Open ↗** included. It polls the worker like the panel does. After a worker restart it
comes back on the same address, so an open window just reconnects. Only this computer can connect,
and only with the token.

**What am I looking at?** The **?** button in the toolbar (or the `?` key) opens a guide to every
element on screen: islands, folders, files and links, the change spikes on changed files, the
worktree ring and why it splits into arcs, glows, beams, ripples and sparks, and the agent orb with
its tool ring, satellites, subagent tethers and blocked/followed rings. Each comes with a small
animated example. Esc, ✕ or a click outside closes it.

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
- `src/popout.ts` serves the panel to its own browser window (see **Pop out**).
- `src/extract.ts` works out files and ops from tool inputs: Claude Code tools, Codex
  `apply_patch`/`shell`, and a best-effort parse of shell commands.
- `src/integrations/` finds what calls touch outside the file tree. Each integration has a folder
  of its own with its code and tests (`kubernetes/`, `orca/`); next to them, `index.ts` lists them
  and merges their answers, `types.ts` is the interface they implement and `args.ts` their shared
  flag parsing. An integration recognises commands, names what they touched with keys like `k8s:<context>/<namespace>/<Kind>/<name>` or
  `orca:Orca/<area>/<name>` and an op each, and may read local files (kubeconfig, manifests,
  `orca-plugin.json`) but never run anything. The worker adds these as `resources` to the call, and
  `integrations.list` gives the panel each integration's icon, colours and level names as plain data;
  no integration code runs in the panel. A key's first segment (`k8s:homelab`) is its island.
- `panel/` is an HTML canvas panel, plain ES modules with no dependencies:
  - `main.js`: wiring, data, controls, and the frame loop (it stops redrawing while the scene is at rest)
  - `scene.js`: the scene model (folders, files, agents, tool calls), with the modules below mixed in
  - `physics.js`: the graph view's force simulation and Barnes-Hut quadtree
  - `tree-layout.js`: the tree view's balloon layout and island packing
  - `camera.js`: auto-fit and following an agent
  - `render.js`: drawing
  - `guide.js`: the **?** guide to the visual elements, with SVG examples
  - `palette.js`, `constants.js`: colours, file types and shared timings
  - `settings.js`: the options (Orca settings, or localStorage outside Orca) and the ⚙ menu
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
