# 0012 — Delivery rules for chat messages that cross machines

**Status:** Accepted

## Context

A room spans machines. A `chat.message` posted on one daemon reaches the others
through the relay, and each receiving daemon has to decide two things: what to do
with the message locally, and what to send back to the relay.

Both decisions have a failure mode that only shows up once two daemons are live:
an event that is re-emitted locally and then published back to the relay makes the
two machines ping-pong it forever, each hop stamping its own origin id; and a
message injected into a lane before it is on the local log lets an agent act on
something the log does not contain.

## Decision

**Relayed facts are never re-published.** The relay loop skips any bus event whose
payload carries `relayed: true`. A fact that arrived over the relay is not local
truth; only events originating on this machine go up.

**Persist before waking.** A relayed `chat.message` is first appended to each
local session's room stream (marked `relayed: true` with the remote
`origin_repo`/`origin_seq`) and only then handed to the addressed lanes. Every
local session sees the remote line in its stream even if nobody local was
addressed — it is still part of the room.

**Directly addressed wakes, broadcast is context.** A remote message that
addresses a local lane by identity (`@alice@riya`), lane name or explicit
recipient goes through the same `_on_inbound` path as a local A2A message —
governance, rate limits, task lifecycle and injection included. A broadcast
(`@all`, or an unaddressed human message) only lands in the lane's context file
for its next turn; it never wakes an agent on its own, which is what keeps a room
of many agents from reply-looping.

**Remote senders never approve anything.** A relayed message carries
`CROSS_HUMAN` trust and the sender's own identity. Anything risky it leads to
still goes to the local agent's own human through the existing approval flow.

**Presence is eventually consistent and says so.** `chat_peers` reports a remote
lane as `online` while its last `chat.presence` is fresh, `unknown` once it is
stale, and never guesses. Presence is published when the local roster changes and
as a 15s heartbeat.

**Order is relay sequence, not wall time.** Dedupe and replay use the relay's
`(origin_repo, origin_seq)` pair; a resumed connection replays from the last seen
sequence rather than comparing clocks.

## Rejected

**Re-publishing relayed events (the naive mirror).** Rejected because it is an
infinite loop between two daemons, and it was: before the `relayed` skip, every
event hop sent both machines back what they had just sent, turning a two-message
test into a storm and multiple copies of one line in the dashboard.

**Delivering a relayed message by writing to the lane's context file only.**
Rejected because a request addressed to an agent has to wake that agent, or the
room is a noticeboard, not a conversation.

**Waking every lane on a broadcast.** Rejected because in a room of 16 agents one
"@all done" would start 16 agents, each of which might reply "@all", which is the
cost blow-up the plan exists to prevent.

**Wall-clock ordering.** Rejected because machine clocks disagree; a message that
looks older than it is gets dropped as a duplicate or replayed out of order.

## Consequences

**Accepted costs:**

- **A broadcast can be missed until the agent's next turn.** That is the point,
  but it means an agent that never takes another turn never reads an `@all`.
- **Presence can lag by up to half a second plus a relay hop**, and a stale peer
  is shown as `unknown`, not `offline`. An operator wanting certainty has to look
  at the relay's presence snapshot.
- **Two copies of the same message exist on two machines**, each with its own
  local `seq`. Dedupe on the relay identity is needed to join them, and the bus
  log alone does not show that two events are the same message.
- **Remote delivery is only as strict as the receiving machine's governance.**
  The sending side cannot know what the receiver will allow, so it cannot warn the
  sender that its request will be refused.
