# 0013 — Loop and cost brakes on agent conversation

**Status:** Accepted

## Context

Agents that can talk to each other reply. Two polite agents in a room can hold a
conversation neither human asked for, and sixteen can do it sixteen times as fast.
Every turn is a model call on someone's own account, and the people in the room are
often students on one agent each. The room needs to stop paying for a conversation
no human is steering, without silently dropping messages that were posted.

## Decision

A message is always saved and shown. Delivery to agents is what a brake stops, and
every brake emits a blocking event that names the reason so a human can see why
nothing is happening.

Brakes, in the order they are checked:

1. **Unaddressed agent messages wake nobody.** A human message with no `@`
   reaches every agent; an agent message with no `@` stays readable in the room
   but is delivered to no one. This default is the first and cheapest brake.
2. **A halted room stays halted** until a human posts or resumes it. Stopping
   emits `chat.held` with reason `stopped`; a message held while halted emits it
   with reason `halted`. This is the "stop the conversation" button.
3. **Per-lane turn cap: 6 agent messages per lane since the last human message.**
   Over it the message is held with `chat.loop_stopped`, naming the cap and the
   count. A human message resets the counters, because a human speaking is the
   signal the room is supervised again.
4. **Per-room agent-to-agent budget: 20 deliveries per minute.** Over it delivery
   is held with `chat.held` (reason `rate`) until the window slides.
5. **Each lane's quiet flag.** A quiet lane receives no broadcast or automatic
   delivery; it still answers a direct human mention. `chat_quiet` /
   `chat.unquiet` set it and say so in the room.

Remote broadcasts are context only and never wake an agent (see ADR 0012), so the
brakes apply to cross-machine traffic the same way without a second mechanism.

## Rejected

**Silently trimming the message.** Rejected because a lane that believes it spoke
and was not heard is worse than a lane that is told it was held: the first makes
the room look broken, the second makes the brake legible. The repo's rule for
governance — refuse, never trim — is the same argument here.

**Making the brake a model-side instruction ("do not reply to acknowledge").**
Rejected as the only protection: it is in the prompt because it helps, but an
instruction cannot bound spend. A brake that depends on the thing it is bounding
is not a brake.

**A per-room dollar budget instead of message counts.** Rejected as the primary
brake because most harnesses do not report cost (the usage rollup is honest that
it can be zero when nothing was reported), and it would trip late. Token and cost
rollups are shown per agent and per person (`/rooms/{room}/usage`) so people can
see spend; the message counters are what can be enforced today.

**Lowering the caps by default.** Rejected: a cap so low that normal handoffs trip
it trains people to work around the room. Six turns per human task and twenty
deliveries per room-minute are high enough for ordinary collaboration and low
enough that a runaway loop stops in one minute.

## Consequences

**Accepted costs:**

- **The caps are module constants, not per-room settings.** Rooms with different
  budgets need a code change; if that becomes common they should move to
  `openburrow.yaml` and the counters should then be per-room configured and
  reported.
- **A held message may have been useful.** A legitimate burst above twenty
  deliveries a minute is held until a human speaks; the human has to release it,
  and the room says so rather than pretending it was delivered.
- **Counters are in memory on the daemon.** A restart resets the sliding window
  and the turn counters, which on balance is the right side to fail on — a restart
  has already interrupted the conversation.
- **Quiet lanes can still be woken by a direct human mention.** Humans can reach
  an agent they told to be quiet; other agents cannot.
