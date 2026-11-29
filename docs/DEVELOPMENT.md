# Agentscope: how it works

Notes for working on the plugin. What it looks like and does is in the [README](../README.md); the **?** button in the panel explains every element on screen.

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
- `src/popout.ts` serves the panel to its own browser window (the **Pop out** button).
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

## Working on it

```sh
orca plugin dev watch . --check --shot ./.orca/shots --json   # load + hot reload
orca plugin test . --json                                      # unit tests
npx -p typescript tsc -p . --noEmit                            # type-check
orca plugin dev request . activity.history --data '{"limit":5}' --json
```

### Tooling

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
