# Free CLIs: use the `custom` adapter

Phase 0 of the group-chat plan asks for a decision per free coding CLI: a real
adapter, or the `custom` adapter with a documented command. This is that
decision.

**A free CLI joins a room through the `custom` adapter, not through a bespoke
adapter class.** The room is harness-agnostic: `custom` writes the prompt to
stdin and reads stdout, and a lane using it gets the same chat tools
(`chat_post`, `chat_read`, `chat_peers`, `ask_human`, the shared task list)
because every lane's chat server comes from the daemon, not from the adapter.
Writing a dedicated adapter for one free CLI would add a second translation path
without adding anything the person in the room can see.

## The contract

A `custom` lane is configured in `openburrow.yaml` (or `burrow session start
--lanes`) with a `command:` list:

```yaml
lanes:
  - name: free-1
    harness: custom
    owner: riya
    command: ["freebuff", "--stdin"]      # example — use the tool's real flags
```

What `custom` promises, and what it does not:

- The prompt is written to stdin, one prompt per line.
- stdout is line-buffered. JSONL lines are parsed like any structured harness;
  anything else falls through the generic fallback parser.
- `use_pty: true` opts into the PTY path for interactive TUIs; the default is a
  plain pipe, because a build script or filter is not a terminal program.
- Exit code 0 ends a turn cleanly; anything else fails the task.

## What is verified and what is not

- The `custom` adapter itself is covered by the adapter translation tests, and
  the mixed-harness scenario (`test_room_scenarios.py::test_scenario_3_*`) runs a
  `custom` lane beside Claude Code, Codex, OpenCode and Gemini lane stubs.
- **A specific free CLI binary has not been run end to end on this machine.**
  No free CLI is installed here, so the real sender/receiver path is unverified
  until someone runs `OPENBURROW_E2E=1` with one. That is recorded rather than
  implied: the command above is an example of shape, not a tested invocation.

## If a free CLI ever needs more

A dedicated adapter is worth it only when the tool exposes something `custom`
cannot use: a structured protocol, a resumable session, or native MCP config.
When that happens, add the adapter following `docs/adapters/authoring.md` and
keep using the same chat MCP server — the room must not learn the tool's name.
