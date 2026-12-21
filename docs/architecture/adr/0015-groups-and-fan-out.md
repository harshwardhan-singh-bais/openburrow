# 0015 — Groups are mentions, fan-out is tasks plus one message

**Status:** Accepted

## Context

With eight agents in a room, `@all` is noise and costs tokens, and naming
agents one by one does not scale. People also want the swarm move of giving
one job to several agents and comparing the results. The room had neither.

## Decision

- **Groups are a second kind of mention.** A lane is in a group named after its
  harness, plus any `--group` given to `burrow open`, which is stored in
  `lane.metadata["groups"]`. `room.addressed()` resolves every mention, both
  local and relayed. A name that matches a lane exactly reaches only that lane;
  otherwise it reaches the whole group.
- **Fan-out is ordinary room primitives, owned by the daemon.** `chat.fan`
  creates one room task per agent and posts one human message that mentions
  them all. No new event type, no new state. `burrow chat fan`, `/fan` in the
  TUI and `/fan` in the dashboard's chat all call it, so they cannot disagree
  about who a fan-out reaches.

## Rejected

- **Named groups as daemon state** (create, rename, membership events). They
  would need a state machine with log entries (rule 2) for something a lane
  can carry from the moment it joins.
- **Group beats exact name.** `@claude-code` would suddenly have reached every
  Claude in the room, a silent change to what existing messages meant.
- **A "manager" agent that splits work.** Agents are blank peers. Splitting is
  done by the human, with groups and the task board.

## Consequences

- Group membership is fixed when an agent joins. Rejoin to change it.
- Fan-out does not make worktrees. Agents opened in place share one folder, so
  `burrow up --worktree` is the documented way to fan out.
