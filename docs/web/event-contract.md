# Dashboard event contract

The dashboard is a thin client. The daemon owns sessions, lanes, plans, approvals,
governance and the append-only bus log; the browser renders what it polls and never
invents a number. This document is the human-readable companion to
`apps/web/src/lib/event-contract.ts`, which is the single switch from daemon event
types to dashboard behaviour.

## One event type, one visual reaction

| Daemon event family | Chat channel | World reaction | Raises alert |
|---|---|---|---|
| `session.*`, `task.*`, `lane.*`, `plan.*` | `session` | character status pose and aura | `task.auth_required`, `task.input_required` |
| `bus.message` | `session` | speech bubble above sender; walk along tunnel when a recipient exists | — |
| `claim.*`, `conflict.*`, `file.*` | `session` | crate per claim; collision ring glows on overlapping claims | `conflict.predicted` |
| `negotiation.*`, `review.*` | `negotiations` | movement between chambers and speech bubble | `negotiation.escalated` |
| `approval.*` | `approvals` | warning bubble and warm beacon pulse | `approval.awaiting`, `approval.escalated` |
| `governance.*`, `delegation.*`, `policy.*` | `governance` | governance bubble and red beacon pulse | `governance.flag`, `delegation.rejected` |
| `brain.*`, `lesson.*` | `brain` | brain event badge | — |
| `handoff.*` | `handoffs` | handoff bubble and walk | — |
| `recovery.*`, `checkpoint.*` | `recovery` | recovery bubble | `recovery.dead_lettered`, `recovery.orphan_requeued` |
| `reel.*` | hidden from chat | none | — |

`messageKind()` uses `payload.intent`, `payload.performative` or `payload.kind` when
present, falling back to the event suffix. `alertFromEvent()` turns only actionable
event types into alert-strip chips; unknown event types stay visible in the chat room
instead of being dropped.

## Numbers and animations

Every number in the shell comes from a daemon response, a derived event count or the
explicit demo fixture:

- lane counts and statuses — `session.show` → `running_lanes`
- claims and collisions — `claim.list`, overlap computed from active claims
- blocking counts — `task.list` states `input_required` / `auth_required` plus pending
  approvals from `approvals.list`
- governance totals — `governance.audit` + `governance.scorecard`
- recovery counters — `daemon.status.recovery`
- world movement, speech bubbles, conflict rings and beacon pulses — new bus events
  after the initial cursor (`seq` incremental), or the selected lane state

Nothing in the live path animates from a timer that is unrelated to a lane state or a
bus event. The demo fixture is a labelled exception: every screen and the world carry
a `Demo` badge and the fixture is deterministic.

## DOM and world identity

Harness identity is fixed in `apps/web/src/lib/harness-identity.ts` and uses colour **and**
a low-poly shape **and** a glyph, so colour is never the only channel:

| Harness | Colour | Shape | Glyph |
|---|---|---|---|
| `claude-code` | `#D97757` | hex | C |
| `codex` | `#10A37F` | diamond | X |
| `crush` | `#E6A532` | square | K |
| `gemini` | `#4C8DF6` | triangle | G |
| `opencode` | `#A78BFA` | circle | O |
| `vscode` | `#38BDF8` | pill | V |
| `aider` | `#F472B6` | diamond | A |
| `goose` | `#FBBF24` | triangle | S |
| `openhands` | `#2DD4BF` | hex | H |
| `mock` | `#94A3B8` | square | M |

Characters in the Three.js scene use the same identity for their torso and head
geometry, and the DOM label uses the same dot colour and glyph. The world scene
animates per lane state: `working` types at the workbench, `waiting_input` /
`waiting_auth` holds up a hand and shakes/nods, `blocked` slumps, `crashed`/`stopped`
sits down, `negotiating` gestures, `watching` scans, and movement along a tunnel is
triggered by A2A message or negotiation events.

## Demo fixture

`apps/web/src/lib/demo-session.ts` exports one deterministic session
(`sess_demo_burrow`) with four lanes (claude-code, codex, crush, gemini), a plan,
claims including a deliberate collision, a pending approval, a blocking task, a
governance flag, negotiation moves, a lesson, a handoff and a recorded event per
milestone. Setting `?demo=1` makes the provider use it and makes every mutating
control read-only. Nothing from the fixture is cached into the live path: the live
path is enabled only when `?demo=1` is absent.

Tests in `apps/web/tests/world.test.ts` pin the fixture invariants, the identity map,
the event contract and claim collision detection. `apps/web/tests/web-contract.test.ts`
pins the generated event schema mirror, bridge version prefix checks and channel
routing for the control-plane additions.

## Generated schema and control-plane additions

`scripts/generate_event_schema.py` scans Python package sources for `event_type=...`
literals and writes `apps/web/src/lib/event-schema.generated.ts` (currently 76 event
types). Run it whenever a daemon event is added or renamed; the web contract tests
assert the list is sorted, unique and includes the dashboard control-plane events.

| Addition | Channel / UI effect |
|---|---|
| `lane.locked`, `lane.unlocked` | session channel; drawer lock state; prompt form disabled |
| `lane.rolled_back` | session channel; audit trail for per-file rollback |
| `daemon.admission_paused`, `daemon.admission_resumed` | session channel; panic dialog and daemon status |
| `webhook.received` | integrations page verification result |
| `script: scripts/generate_event_schema.py` | regenerates the TypeScript event union |

The browser API version handshake is `WEB_API_VERSION = "1"` in
`src/lib/version.ts`, compared with `daemon.status.api_version`; a mismatch renders
the ConnectionBanner until the matching build is loaded.
