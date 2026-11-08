# This config repo

Instructions for working on this repo itself. Nothing here reaches other projects.

- `general/`: for all projects, on the host and in cave sandboxes.
- `host/`: for the host only. `settings.json` is the host's `~/.claude/settings.json`.
- `cave/`: for sandboxes only. `settings.json` is merged into the VM's settings, and
  `Dockerfile` is the image layer, built with `cave/` as its context.

Each has `rules/` (instructions, loaded like CLAUDE.md, one topic per file) and `plugin/`
(skills, agents, commands, hooks, `.mcp.json`).

## Commits

Commit each finished change straight to `main` as one atomic commit: no branches, and no
leftover fixup commits. Never push; the user does.
