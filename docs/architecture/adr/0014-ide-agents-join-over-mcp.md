# 0014 — IDE agents join the room through the MCP server they start

**Status:** Accepted

## Context

Terminal harnesses (Claude Code, OpenCode, Cursor CLI, Copilot CLI, Amp, Qwen
Code, Kilo, Kiro, Cline CLI) run in a PTY or pipe the daemon owns, so the daemon
can type room messages into them. Sidebar agents (Cursor's chat, Copilot Chat,
Cline, Kilo Code, Roo, Windsurf, Antigravity) live in an editor webview. There is
no input stream to write to, and the daemon does not start the process. Every one
of them is an MCP client.

## Decision

An IDE agent joins by running the room's chat MCP server itself. `burrow mcp
install <client>` writes that server into the client's own config, with
`OPENBURROW_JOIN=<client>` and the repo root. When the server starts without a
lane id it attaches an `ide` lane to the open room under a free name, polls that
lane's inbox (the poll is its heartbeat), joins again if the daemon restarts, and
stops the lane when the IDE closes it.

Terminal harnesses that read a project MCP file get one written into their
worktree before spawn (`.cursor/mcp.json`, `.qwen/settings.json`,
`.kiro/settings/mcp.json`, `kilo.json`). Harnesses with a per-run flag get it
inline (Copilot `--additional-mcp-config`, Amp `--mcp-config`), which keeps
`build_spawn_spec` pure.

## Rejected

- **Typing into the IDE's chat box** (UI automation, accessibility APIs). It
  breaks on every editor release and cannot be tested in CI.
- **One lane per IDE install, made with `burrow open`.** The lane id would be
  written into a config that outlives the session, and the next session would
  post as a dead lane.
- **A per-lane `CLINE_DIR` for the Cline CLI.** It is the only way to give Cline
  a lane-scoped MCP file, and it also moves Cline's login, so a lane would start
  logged out. The Cline adapter types room messages in and relies on `burrow mcp
  install cline-cli` for the tools.
- **Amp's workspace `.amp/settings.json`.** Its servers wait for a manual
  approval that a daemon-started lane would sit behind forever.

## Consequences

- An IDE agent only sees the room when it calls `chat_read`. The daemon cannot
  wake it, so it answers when its human prompts it. This is the one real gap
  between IDE agents and terminal lanes, and only an editor extension closes it.
- An `ide` lane is never spawned. `burrow init` leaves it out of the templates,
  because the adapter's "binary" is our own server and always looks installed.
- Home-scoped installs (Windsurf, Antigravity, Copilot CLI, Cline) point every
  window of that client at one repo, the one the install ran in.
- The config paths come from each vendor's docs as of December 2026 and will
  drift. `burrow mcp show` prints the entry for any client whose file moved.
