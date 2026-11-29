<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="Agentscope" width="520">
  </picture>
</p>

# Agentscope — an Orca plugin

[![CI](https://github.com/DaNussi/agent-visualization-orca-plugin/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/DaNussi/agent-visualization-orca-plugin/actions/workflows/ci.yml)
[![Made with AI](https://img.shields.io/badge/made%20with-AI-8A2BE2)](https://claude.com/claude-code)

Watch every AI agent working in Orca, live. Each project is drawn as a graph of its files; each agent is a glowing orb
that flies to the files it works on, with a beam per tool call coloured by what it does: **read**, **edit**, **write**, **delete** or **search**.

![Demo: five simulated agents at work across two projects, then the camera following whoever is busy](assets/screenshots/demo.webp)

## What it does

- **Live, Replay and Demo**: see agents as they work, play back the recorded history Gource style, or try it with simulated agents.
- **One graph per project**: its worktrees share it, with a ring per worktree on the files each one touched.
- **What's running**: tools in progress spin around their agent; shell commands, web fetches and MCP calls orbit it; subagents are tethered to it.
- **Follow an agent**: the camera glides after it, or after whoever is busy.
- **Beyond files**: `kubectl` and `helm` commands light up a Kubernetes cluster, and `orca` commands an Orca island (worktrees, terminals, messages
  between agents).

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/follow.webp" alt="Following an agent"><br><b>Follow an agent</b> and the camera keeps it and its work in view.</td>
    <td width="50%"><img src="assets/screenshots/options.webp" alt="The options menu"><br><b>Options</b>: what to show, down to single clusters; also in Orca's Settings.</td>
  </tr>
  <tr>
    <td colspan="2"><img src="assets/screenshots/guide.webp" alt="The visual guide"><br><b>What am I looking at?</b> The <b>?</b> button explains every element on screen, with an example each.</td>
  </tr>
</table>

## Install

```sh
orca plugin install DaNussi/agent-visualization-orca-plugin
```

Orca asks you to approve what the plugin may access, then open the **Agentscope** panel. It works with Claude Code and Codex, in Orca's terminals and
chats. It reads which tools agents call and on what, never their messages, and doesn't change your files or agents.

## Develop

```sh
npm install
npm run check                    # lint, format, types, manifest, tests
orca plugin dev watch . --check  # load into Orca with hot reload
```

How it works and the tooling are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
