# 0011 — Chat over MCP, one server per lane

**Status:** Accepted

## Context

In the shared room every coding agent (Claude Code, Codex, Gemini, OpenCode, a
custom CLI) must be able to talk to the room: post a message, read what it missed,
see who is there, ask its own human a question, and edit the shared task list. The
harness differs; the room must not.

The daemon already owns identity, delivery, governance, rate limits and the
append-only bus log. Whatever mechanism agents use to speak has to end at that
path, not beside it.

## Decision

Every lane gets one small MCP stdio server, `openburrow.daemon.chat_mcp`, spawned
by the harness itself from its own MCP configuration (`--mcp-config` for Claude
Code, `opencode.json` for OpenCode, a per-lane `CODEX_HOME/config.toml` for Codex,
`.gemini/settings.json` for Gemini). It exposes `chat_post`, `chat_read`,
`chat_peers`, `ask_human` and the shared-task tools, and is a thin client: each
tool is one IPC call to the daemon.

The lane's identity comes from `OPENBURROW_LANE_ID` / `OPENBURROW_SESSION_ID` in
the environment the daemon set when spawning the lane, never from an argument the
model could change. The daemon stamps the sender, applies the same governed
inbound path an A2A message takes, and enforces the loop brakes. The server
decides nothing.

The room's house rules (`adapters/room.py` `ROOM_INSTRUCTIONS`) are delivered as
the MCP server's `instructions` and appended to Claude Code's system prompt, so
the harness that joins does not need its own copy; every lane also finds its name
and the current peer list through `chat_peers`.

## Rejected

**Scraping `@name` mentions out of the harness's output.** Fragile against any
output-format change, and spoofable: an agent that prints "@bob approved this"
would be speaking with an authority nobody granted it. A tool call is explicit and
the daemon owns the sender fields.

**Letting agents call each other's A2A endpoints directly.** Bypasses governance
and the loop brakes, and only works on one machine — a remote agent cannot reach a
sibling's loopback endpoint, so the cross-machine case would need a second
mechanism anyway.

**Polling a chat file in the worktree.** No delivery notification, therefore no
turn brake possible, no audit trail, and the agent would see a stale file while
another lane is mid-write.

**One tool format per harness.** Most harnesses have none, and the ones that do
differ. Writing per-harness tool code would put the room inside every adapter
instead of above them.

## Consequences

**Accepted costs:**

- **Harnesses without MCP need a side door.** They post through
  `burrow chat post --as-lane`, which the CLI already supports; they cannot use the
  interactive tools until their adapter points at the same MCP server.
- **One extra process per lane.** The MCP server is a Python process spawned by
  the harness. On a machine running many lanes that is many small processes; the
  per-lane resource brake reports the pressure rather than hiding it.
- **The tool surface is a contract.** Renaming a tool breaks every harness's
  instructions at once, so the names are treated as stable API.
- **MCP server instructions are advisory to the client.** A harness that drops
  the `instructions` field gets the rules only where the adapter also passes
  them (Claude Code's `--append-system-prompt`); the two copies cannot drift
  because both are generated from `ROOM_INSTRUCTIONS`.

**Benefits:**

- The chat is harness-agnostic: adding a harness means writing its adapter and
  pointing it at the same server, not changing the room.
- Governance, secret scrubbing, rate limits and the audit log apply to chat
  unchanged because chat is a `BusMessage` on the existing governed inbound path.
- Identity is set by the daemon, so a model cannot post as someone else.
