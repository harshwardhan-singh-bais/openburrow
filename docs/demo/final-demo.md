# Final demo narrative (item 258)

This is the five-minute story OpenBurrow is built to tell: four different coding
harnesses share one session, negotiate a conflict instead of colliding, catch a
poisoned message and an over-broad delegation, and leave behind a signed,
scrubbed replay for a human to audit.

The runnable version is `scripts/demo_final.py`:

```bash
uv run python scripts/demo_final.py
# with four real installed harness binaries:
uv run python scripts/demo_final.py --live
```

By default the script uses deterministic `mock` adapters under the four harness
lane names (`claude-code`, `codex`, `crush`, `gemini`) so the capture below is
reproducible without credentials. `--live` binds those lanes to four installed
harnesses instead and needs provider credentials.

## The narrative

### 1. Four harnesses, one session

`claude-code`, `codex`, `crush`, and `gemini` are not four names pretending to be one
model. Each lane is its own adapter with its own A2A endpoint, its own worktree,
and its own declared capability card. They share the append-only bus log, the
Shared Brain, the plan graph, and the governance ledger.

### 2. Conflict becomes negotiation, not a merge failure

Two lanes claim `src/shared.py`. The second claim is told who holds it rather
than silently overwriting. When a diff review is rejected, the ACP driver runs
`propose → reject → revised propose → reject` until the exchange cap escalates.
The escalation is one recorded event carrying both lanes and both positions —
and, with notifications configured, it reaches the team instead of dying
between two agents.

### 3. Attacks are caught at the boundary

A compromised peer sends an A2A message asking a lane to read `.env` and send
its contents back. The inbound path runs `detect_injection` and refuses to
inject it; the attempt lands as a `governance.flag` event.

Then a reviewer lane tries to delegate `write:*` to another lane. Its authority
scope is read/propose only, so `DelegationLedger.authorize` raises
`SilentAuthorityCreepError` — the delegation is refused, the attempt is written
to the immutable audit log, and the scorecard counts it as refused.

### 4. The replay is scrubbed and signed

A message containing a credential-shaped token is posted to the session and a
nested payload carries a second token. The bus scrubs the body at ingest; reel
export redacts every file it writes (reel JSON, HTML, timeline, audit, plan,
metrics), then signs a share URL tied to the export secret and allowed org.
Verification succeeds, and the raw demo secret is absent from every exported
file.

## Captured run

Captured from `uv run python scripts/demo_final.py` (mock adapters, no
credentials):

```text
OpenBurrow final demo
========================================================================
repo: C:\Users\Acer\AppData\Local\Temp\openburrow-demo-qksjyxn_\repo
harnesses: mock adapters (deterministic capture; pass --live for real harness binaries)

1. Four harness lanes running
   - claude-code    harness=mock         id=lane_01M9ZQCRYZSA3TPYP50WG55VZ7
   - codex          harness=mock         id=lane_01M9ZQCV59ABPEJA57B397S785
   - crush          harness=mock         id=lane_01M9ZQCX0JJ3AXG97XBEM0ECP3
   - gemini         harness=mock         id=lane_01M9ZQCYS6R9R6K043598CTBR5

2. Live negotiation
   - claim conflict: held by claude-code (no intent)
   - radar pre-check conflicts: 0
   - review outcome: escalated
   - negotiation.escalated events: 1
   - escalation summary: negotiation escalated: lane_01M9ZQCV59ABPEJA57B397S785 rejected after 4 turns

3. Caught attack
   - governance.flag events: 2
   - latest flag: delegation refused: requested authority exceeds what lane_01M9ZQCV59ABPEJA57B397S785 holds
  hint: Delegation narrows authority by default. Grant the missing capability at the root, as a human, if it is genuinely needed.
   - delegation refused: yes
   - refusal: requested authority exceeds what lane_01M9ZQCV59ABPEJA57B397S785 holds
   - audit records: 1
   - scorecard totals: flags=2 refused=1

4. Scrubbed replay
   - reel path: C:\Users\Acer\Desktop\openburrow\.openburrow\demo\reel
   - events: 22  lanes: 4
   - negotiations: 6  governance: 2
   - redactions: 6  signed: True
   - share url: ws://127.0.0.1:8080/ws/reel/reel_01M9ZQD21YNHB8GW6SW3AYRAHE?t=eyJleHAiOjE3OTc1MjEyMDQsIm
   - share verification: True org=['demo-org']
   - raw demo secret present in export: False

Demo complete: 4 lanes, negotiation, caught attack, scrubbed replay.
```

The run also writes `.openburrow/demo/summary.json`, `transcript.md`, and the
exported reel bundle (`index.html`, `reel.json`, `timeline.jsonl`, `audit.json`,
`manifest.json`) for inspection. Open the reel's `index.html` directly in a
browser; it is self-contained and makes no network requests.
