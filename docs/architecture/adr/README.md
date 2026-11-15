# Architecture decision records

Each record states a decision, the context that forced it, what was rejected, and
what it cost. The cost section is the one that matters — a decision record without
a stated downside is a press release.

| # | Decision | Cost accepted |
|---|---|---|
| [0001](0001-protocol-grounding.md) | Speak A2A rather than a bespoke bus format | Conformance is not ours to define; we inherit protocol churn |
| [0002](0002-mcp-passthrough.md) | Pass MCP through untouched | We cannot enforce tool-level policy |
| [0003](0003-governance-layer.md) | Add a governance layer the protocols do not have | A whole stage of work no protocol requires |
| [0004](0004-append-only-bus-log.md) | Append-only log as the single source of truth | No in-place correction; mistakes are permanent records |
| [0005](0005-python-not-rust.md) | Python for the core | No single static binary |
| [0006](0006-sqlite-and-postgres.md) | SQLite locally, Postgres for the relay | Two database paths to keep working |
| [0007](0007-crdt-as-projection.md) | CRDT as a projection, not a record | No offline-first editing of the plan |
| [0008](0008-claims-not-locks.md) | Claims are advisory, not locks | Two lanes *can* write the same file |
| [0009](0009-detection-vs-enforcement.md) | Separate detection from enforcement | Two modules, two threshold sets, more surface |
| [0010](0010-adapter-protocol.md) | A seven-operation adapter protocol | Harnesses with unusual models fit awkwardly |
| [0011](0011-chat-over-mcp.md) | Agents speak to the room through a per-lane MCP server | Harnesses without MCP need a CLI side door; one process per lane |
| [0012](0012-remote-chat-delivery.md) | Relayed chat is persisted before waking, addressed wakes, broadcast is context, and is never republished | Presence lags; two local copies of one message; the receiving machine's governance decides |
| [0013](0013-chat-loop-brakes.md) | Loop and cost brakes hold delivery, never the message | Caps are constants, not per-room settings; a held burst needs a human |
| [0014](0014-ide-agents-join-over-mcp.md) | IDE agents join by starting the chat MCP server, which attaches its own lane | The daemon cannot wake an IDE agent; home-scoped installs serve one repo |
| [0015](0015-groups-and-fan-out.md) | Groups are mentions resolved by `room.addressed`; fan-out is one task per agent plus one message | Membership is fixed at join; fan-out needs `--worktree` |
| [0016](0016-accounts-via-clerk-on-the-relay.md) | Clerk signs people in; the relay verifies its JWKS and owns rooms, roles and invites | Removed members keep a live room JWT until it expires |

## Format

Each record has four sections:

- **Context** — what made this a decision rather than a default.
- **Decision** — what we do, stated as an instruction.
- **Rejected** — the alternatives, and specifically why each was worse. This is the
  section that stops a decision being relitigated every six months.
- **Consequences** — including the parts we do not like. A record that only lists
  benefits will be trusted until the first problem, and then discarded entirely.
