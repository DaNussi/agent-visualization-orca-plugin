# Agent Swarm — an Orca plugin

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

Use **This workspace / All workspaces** to scope the view. **Layout: graph** is a force
simulation like Obsidian's graph view: drag a file or folder to pull it around, hover one to
highlight its links. **Layout: tree** is a tidy fixed layout. Folders that only hold one subfolder
(`src/main/java/...`) show as a single node. Scroll to zoom, drag the background to pan,
double-click or **Fit** to return to auto-framing. Hover a file, folder or agent for details.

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
- `panel/` is an HTML canvas panel (`scene.js` physics and rendering, `main.js` wiring, `demo.js`).
  Opening `panel/index.html` in a plain browser runs the demo.

Transcripts are read on this machine only: agents on SSH or WSL hosts are not shown yet.

## Develop

```sh
orca plugin dev watch . --check --shot ./.orca/shots --json   # load + hot reload
orca plugin test . --json                                      # unit tests
npx -p typescript tsc -p . --noEmit                            # type-check
orca plugin dev request . activity.history --data '{"limit":5}' --json
```
