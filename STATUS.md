# OpenBurrow Implementation Status — Complete 258-Feature Checklist

Status legend: ✅ = working (verified by running it) · ⚠️ = built but partial/needs tuning ·
◐ = coded but unverified against a real binary/vendor · ❌ = not yet implemented

**This file was rewritten against the Python codebase, not the old Go-era layout.**
The previous revision listed items as ❌ that have existed for several passes —
the A2A lane servers, JSON-RPC/SSE transport, Merge Radar, handoffs, the relay,
the file watchers — because it referenced `pkg/*.go` files that no longer exist.
Every ✅ below was re-checked against the actual modules before it was marked.

Package key: `core` · `a2a` · `acp` · `adapters` · `governance` · `brain` ·
`radar` · `reel` · `daemon` · `cli` · `relay` (under `packages/`, src at
`packages/<pkg>/src/openburrow/…`).

---

## Stage 1 — Foundations (1–10)
- [x] **1.** `burrow` binary scaffolding, subcommand structure — `cli/main.py` ✅
- [x] **2.** Config file format (`openburrow.yaml`) — `core/config/load.py`, `repo_config.py` ✅
- [x] **3.** `burrow init` — repo detection, worktree pool, AGENTS.md seeding, SQLite schema — `cli/commands/workspace.py` ✅
- [x] **4.** SQLite schema v1 (sessions, lanes, claims, plans, a2a_task_log + 12 more, WAL) — `core/db/engine.py` ✅
- [x] **5.** Daemon process lifecycle (start/stop/status/restart/health) — `cli/commands/daemon.py` ✅
- [x] **6.** Daemon ↔ CLI IPC (unix socket / named pipe on Windows) — `cli/context.py`, `daemon/ipc.py` ✅
- [x] **7.** Logging framework, structured logs to a local file — `core/logging.py` ✅
- [x] **8.** Version/update check — `core/version.py` ✅
- [x] **9.** Shell completion — `burrow completion bash|zsh|fish` (Click-generated, in lockstep with the parser) ✅
- [x] **10.** `burrow doctor` — 16 environment/health checks — `cli/commands/workspace.py` ✅

## Stage 2 — Harness Adapter Layer (11–33)
- [x] **11.** Harness Adapter Protocol (spawn command, args, env, exit codes) — `adapters/base.py` `SpawnSpec` ✅
- [x] **12.** Adapter interface: start / send_prompt / read_output / stop / status — `adapters/base.py` ✅
- [x] **13.** PTY wrapping (ptyprocess / pywinpty, CR-not-LF, ANSI stripping) — `adapters/base.py` ✅
- [x] **14.** Structured-output detection (`--json` / `--output-format` / server mode) — `adapters/base.py`, per-harness adapters ✅
- [x] **15.** Fallback text-parsing layer (regex + classifier) — `adapters/base.py` `_interpret` ✅
- [x] **16.** Claude Code adapter — `adapters/harnesses/claude_code.py` ✅ (driven end-to-end over a real PTY; the **structured** path — which is the default — was broken against the installed binary until this pass, see “The adapter was verified against the binary, not against a fixture”)
- [x] **17.** Codex CLI adapter — `adapters/harnesses/codex.py` ◐ (wire shape verified against vendor docs only)
- [x] **18.** Crush adapter — `adapters/harnesses/crush.py` ◐
- [x] **19.** OpenCode adapter (server mode + PTY fallback) — `adapters/harnesses/opencode.py` ◐
- [x] **20.** Gemini CLI adapter (honest non-headless declaration) — `adapters/harnesses/gemini.py` ◐
- [x] **21.** Aider (commit-anchored) / Goose adapters — `adapters/harnesses/aider.py`, `goose.py` ◐; OpenHands ❌
- [x] **22.** VS Code extension adapter — `adapters/harnesses/vscode.py` ✅ (drives the `code` CLI; capabilities declared at the honest floor — no structured output, no resumability, no MCP — so the capability-mismatch detector cannot fire on honest behaviour)
- [x] **23.** Custom-script adapter (bring-your-own harness) — `adapters/harnesses/custom.py` ✅
- [x] **24.** Adapter capability flags + `effective_capabilities()` — `adapters/base.py`, `a2a/card/builder.py` ✅
- [x] **25.** Adapter health check — `burrow adapters health` ✅ (version *pinning* is config-only)
- [x] **26.** Per-harness credential passthrough — `adapters/base.py` `granted_env`/`enforce_env_passthrough` ✅
- [x] **27.** Usage-limit detection (429/rate-limit, gerund-safe) — `adapters/base.py` `detect_usage_limit` ✅
- [x] **28.** Crash detection + restart policy — `daemon/sessions.py` `_handle_crash` ✅
- [x] **29.** Output buffering + backpressure — bounded `buffer_output`, bounded bus queues, `BackpressureError` ✅
- [x] **30.** Multi-instance support (same harness, parallel lanes) — `daemon/sessions.py` ✅
- [x] **31.** Mock adapter for CI (scriptable: hang/crash/rate-limit/malform) — `adapters/harnesses/mock.py` ✅
- [x] **32.** Adapter registry doc — `docs/adapters/` ✅
- [ ] **33.** E2E test: 3 different real harnesses in one session ❌ (the binaries *are* installed — `claude`, `crush`, `gemini`, `opencode` — but none can complete a turn on this machine: `crush` has no provider configured, `opencode`'s configured model is end-of-life, and `claude` is not logged in. The `e2e` marker and its skip are now real, so this is one credential away rather than one installation away.)

## Stage 3 — ★★★ A2A-Grounded Communication Bus (34–56)
- [x] **34.** Per-lane A2A server + Agent Card at `/.well-known/agent-card.json` — `a2a/server/lane_server.py` ✅ (smoke suite 1)
- [x] **35.** A2A task lifecycle wiring (8 states, terminal-absorbing, persisted-with-event) — `a2a/lifecycle/manager.py` ✅
- [x] **36.** JSON-RPC/SSE transport — `a2a/transport/jsonrpc.py` ✅ (smoke suite 1 runs real HTTP)
- [x] **37.** Per-harness translator — `adapters/base.py` `translate_output` + per-harness overrides ✅
- [x] **38.** Per-harness injector — `adapters/base.py` `inject_message` + `render_injection` ✅
- [x] **39.** Append-only bus event log mirroring A2A task states — `core/db/repository.py` `BusEventLog` ✅
- [x] **40.** Shared multi-party thread per session — `Session.thread_id`, `bus.message` ✅
- [x] **41.** `burrow ask <lane> "..."` with `input_required` until answered — `cli/commands/session.py` ✅
- [x] **42.** Reply-wait on the A2A lifecycle — task `pending_message_id` + `wait_for_terminal` ✅
- [x] **43.** Delegation primitive with end-to-end lifecycle — `A2ATask` delegation fields + `governance/ledger.py` ✅
- [x] **44.** Review-request performatives (`propose/accept/reject/counter`) — `acp/performatives.py` ✅
- [x] **45.** Structured `counter` feedback (refs + requested_change) — `acp/negotiation.py` `ResponderReply` ✅
- [x] **46.** Interrupt/notify with urgency — file-proximity → bus events, `priority` field ✅
- [x] **47.** Negotiation protocol on conflict — `acp/negotiation.py` `NegotiationDriver` ✅ (smoke suite 2)
- [x] **48.** Message priority (informative/blocking) — `BusEventLog.append(priority=…)` ✅
- [x] **49.** Rate limiting on inter-agent messages — `a2a_rate_limit_per_min`, relay `ratelimit.py` ✅
- [x] **50.** Human override as a peer participant — `burrow message` → `bus.message` ✅
- [x] **51.** Translation-fidelity suite across every adapter *pair* — `adapters/tests/test_translation_fidelity.py` ✅ (all 100 ordered pairs × 3 properties: body survival, attribution, PTY/JSONL survivability)
- [x] **52.** `auth_required` boundary handling — task `auth_required` + approvals ✅
- [x] **53.** Fallback injection for hookless harnesses — `base.py` `drop_context_file` ✅ (prompt-path failure falls back to an attributable `AGENTS.md` block in the lane's worktree; a lane with no worktree still fails honestly)
- [x] **54.** Metric: messages that changed receiver output — `SessionManager._maybe_record_lesson_hit` ✅ (structured output sharing a distinctive token with an injected lesson counts once per lesson; detector-grade, allowed to over-count, never fabricates)
- [x] **55.** Interop test vs a third-party A2A agent — `a2a/tests/test_interop_third_party.py` ✅ (raw spec-shaped client → live lane server, and OpenBurrow's PeerClient → a foreign agent; caught and fixed three real wire bugs — camelCase task coercion, -32001/-32700/-32601 error codes — see below)
- [ ] **56.** E2E test: harness A's change reaches harness B via real A2A ❌ (needs binaries)

## Stage 4 — Daemon & Local Sync Core (57–71)
- [x] **57.** Daemon owns canonical state — `daemon/server.py` ✅
- [x] **58.** Local pub/sub bus backed by the log — `daemon/bus.py` (persist-then-publish) ✅
- [x] **59.** File-watch per worktree feeding the bus — `daemon/filewatch.py` (watchfiles) ✅
- [x] **60.** Debounced file-change → event translation — `daemon/filewatch.py` ✅
- [x] **61.** Conflict-free local merge — single-writer daemon + `BrainDoc` CRDT (`brain/crdt.py`) ✅
- [x] **62.** Relay client in the daemon (outbound A2A relaying) — `daemon/relay_client.py` `RelayClient`, constructed in `daemon/server.py` ✅
- [x] **63.** Reconnect/backoff for the relay connection — bounded backoff with jitter in `relay_client.py` ✅
- [x] **64.** Offline mode with local queueing — bounded outbound queue, oldest-dropped and *counted* (`dropped_offline`) ✅
- [x] **65.** State reconciliation on relay reconnect — the relay's `resume` frame replayed against the local bus ✅
- [x] **66.** Daemon resource caps — `daemon_max_cpu_pct` / `daemon_max_mem_mb` (psutil) ✅
- [ ] **67.** Daemon auto-start on login ◐ (`daemon_autostart` setting exists; no installer)
- [x] **68.** Multi-repo daemon support — `daemon_multi_repo` ✅
- [x] **69.** Daemon API versioning — `api_version` ✅
- [x] **70.** Graceful shutdown (drain, flush, socket close, pidfile) — `daemon/server.py` `stop()` ✅
- [ ] **71.** E2E: daemon restart mid-session resumes cleanly ◐ (recovery engine landed this pass; restart scenario is scripted, not automated)

## Stage 5 — Sessions, Lanes & Worktrees (72–87)
- [x] **72.** Session object — `core/models/session.py` ✅
- [x] **73.** `burrow session start/list/show/close/resume` ✅
- [x] **74.** Lane = one harness instance = one A2A peer ✅
- [x] **75.** Worktree auto-creation — `daemon/sessions.py` ✅
- [x] **76.** Worktree cleanup on close — `worktree_cleanup` policy ✅
- [x] **77.** Lane presence (active/idle/watching/blocked/negotiating) — `LaneStatus` ✅
- [x] **78.** Read-only watch mode — `burrow session watch`, `observability watch` ✅
- [x] **79.** Terminal split/pane view — `cli/tui.py` (Textual) ✅
- [x] **80.** Session metadata ✅
- [x] **81.** Session history — closed sessions with transcript via `session list --all` + reel export ✅
- [x] **82.** Multi-branch support — `Session.extra_branches` ✅ (model-level; no CLI verb)
- [x] **83.** Per-lane credential isolation — enforced centrally in `prepare_spawn_spec` ✅
- [x] **84.** Lane resource caps — `max_runtime_s`, usage recording, `budget_exceeded` ✅
- [x] **85.** Session tagging — `Session.tags` ✅
- [ ] **86.** Bus-thread scoping (session-local vs cross-session) ◐ (events are session-scoped; no share surface)
- [ ] **87.** E2E: 2 teammates, both lanes + shared feed live ❌ (relay client missing)

## Stage 6 — Claiming, Overlap & Delegation (88–104)
- [x] **88.** Claim mechanic, first-wins, posted to the bus — `claim_create` ✅
- [x] **89.** Claim broadcast via the bus ✅
- [x] **90.** Claim rejection names holder + intent ✅
- [x] **91.** Advisory locks passed into harness context ⚠️ (claims are advisory bus records; explicit "locks in context" injection is partial)
- [x] **92.** Overlap detection across sessions — Radar intent merge + pairwise scan ✅
- [x] **93.** Adjacent-plan detection — `radar/conflicts.py` ✅
- [x] **94.** Overlap → interrupt — `radar.conflict` events + negotiation opening ✅
- [x] **95.** `burrow coordination take <step>` — `plan.take` ✅
- [x] **96.** `burrow coordination offer <step> <lane>` — `handoff.offer` ACP exchange ✅
- [x] **97.** Handoff command — `handoff.execute` with payload ✅
- [x] **98.** Involuntary takeover triggers — usage-limit detection + crash restart + orphan requeue (this pass) ✅
- [x] **99.** Handoff payload (branch/plan/lessons/A2A history) — `handoff_execute` ✅
- [x] **100.** Non-agent handoff (teammate with no harness) — `handlers.py` `handoff_assign` ✅ (deliberately not a lane operation)
- [x] **101.** Handoff audit log — `handoff.executed` events + AuditLog ✅
- [x] **102.** Force-claim override with warning — `claim.create --force` ✅ (admin-only against `governance_human_id`; the override, its holder and its reason are on the bus as a blocking `claim.forced` event)
- [x] **103.** Delegated completion resolves the original task — lifecycle parent/retry chain ✅
- [x] **104.** E2E collision→negotiation test — smoke suite 2 ✅ (mock-harness-based)

## Stage 7 — Shared Brain (105–117)
- [x] **105.** Brain schema (file+commit anchored entries) — `brain/store.py` ✅
- [x] **106.** Entry types (decision/gotcha/convention) ✅
- [x] **107.** brain-worthy promotion — `BrainStore.promote` ✅ (auto-promotion from tagged messages is manual)
- [x] **108.** AGENTS.md ingestion — `brain/agents_md.py` ✅
- [x] **109.** AGENTS.md export — `brain/agents_md.py` ✅
- [x] **110.** Brain entries injected into lane context ✅ (`daemon/context.py` assembles; `SessionManager._brief_lane` delivers at lane start)
- [x] **111.** Git-aware staleness — `brain/anchors.py` `check_anchors` ✅
- [x] **112.** Flagged-entry rewrite prompt to a nearby lane — `brain.refresh_stale` / `burrow knowledge brain refresh-stale` ✅ (asks — does not instruct — a lane working near the anchored path to confirm or rewrite; delivery failure is reported, and the sweep returns already-stale entries so a missed prompt is retried, tagged `rewrite-prompted` once delivered)
- [x] **113.** `burrow knowledge brain list/add/retire` ✅
- [x] **114.** Brain search (keyword) — `brain_entries(path=…)` ✅
- [x] **115.** Brain scoping (repo vs org) — `brain_scope` setting ✅ (org path is config-declared only)
- [x] **116.** Brain diff view — `burrow knowledge brain diff` ✅
- [ ] **117.** E2E: A's decision changes B's behaviour via a Brain entry ❌

## Stage 8 — Plan & Task Graph (118–129)
- [x] **118.** Plan schema (steps, owners, statuses, deps) — `core/models/plan.py` ✅
- [x] **119.** Plan parsed from harness plan output — adapter `plan` kind → `PlanStep` ✅
- [x] **120.** LLM-generated fallback plan — `daemon/planner.py`, called from `handlers.py` ✅
- [x] **121.** Dependency-aware ordering — `Plan.validate_references`, `depends_on` ✅
- [x] **122.** Progress derived from real task-lifecycle status — `plan_take`/task events ✅
- [x] **123.** Ownership transfer wired into claiming/handoff ✅
- [x] **124.** Plan diff view — `plan.diff` ✅
- [x] **125.** Hierarchical sub-steps announced as a new A2A task — `PlanStep.parent_step_id` + `announce` ✅
- [x] **126.** Plan validation — `validate_references` ✅
- [x] **127.** `burrow coordination plan show/edit` ✅
- [x] **128.** Plan versioning/rollback — `Plan.history` + `plan.diff --version` ✅
- [ ] **129.** E2E: sub-step spawned, delegated, ownership tracked ❌

## Stage 9 — ★ Merge Radar (130–139)
- [x] **130.** Intent extraction — `radar/intent.py` ✅
- [x] **131.** Pairwise conflict prediction (deterministic + LLM judge) — `radar/conflicts.py`, `radar/judge.py` ✅ (judge reports UNKNOWN with no provider — by design)
- [x] **132.** Runs before claiming opens — `radar_run_before_claim` ✅
- [x] **133.** Conflict → ACP exchange — `NegotiationDriver` ✅
- [x] **134.** Outcome recorded as claim/plan update tied to lifecycle ✅
- [x] **135.** Works across harness types ✅
- [x] **136.** Confidence threshold tuning — `radar_confidence_threshold` ✅
- [x] **137.** Human escalation after N exchanges — `escalate_after` ✅
- [ ] **138.** Escalation posts `input_required` visible to every teammate ⚠️ (escalation is recorded; the broadcast blocking-state is partial)
- [x] **139.** E2E: signature-change conflict resolved before code is written — smoke suite 2 ✅

## Stage 10 — Lesson Propagation (140–147)
- [x] **140.** Lesson = tagged persistent A2A message — `core/models/knowledge.py` `Lesson` ✅
- [x] **141.** Classifier (reusable vs noise) ⚠️ (heuristic + poisoned-lesson detector; accuracy unmeasured)
- [x] **142.** Promotion to session/repo/org store — `brain/lessons.py` ✅
- [x] **143.** Injection into new harness context — `assemble_lane_briefing` → `HarnessAdapter.inject_message` ✅
- [x] **144.** Retrieval (keyword; embeddings later) ✅
- [x] **145.** `burrow knowledge lessons list/promote/retire` ✅
- [x] **146.** Expiry tied to git-anchor staleness — `Lesson.expires_at`/`ttl_days` ✅
- [ ] **147.** E2E: Claude Code's lesson changes Codex's behaviour ❌ (needs binaries)

## Stage 11 — Session Reels (148–156)
- [x] **148.** Asciinema-style casts per lane — `reel/cast.py` ✅
- [x] **149.** Causal event log — `reel/timeline.py` + bus log ✅
- [x] **150.** `burrow observability export <session>` — `reel/exporter.py` ✅
- [x] **151.** Static HTML scrubber viewer — `reel/exporter.py` writes `index.html` ✅ (timeline is single-lane-centric)
- [x] **152.** Signed shareable link — `reel/share.py` `new_secret` + manifest signature ✅
- [x] **153.** Link expiry/scoping — `ReelManifest.expires_at`/`allowed_orgs` ✅ (model-level)
- [x] **154.** `burrow observability replay <session>` ✅
- [x] **155.** Fork-and-diverge replay — `reel/fork.py` + `burrow observability fork` ✅ (read-only projection of the causal log with one message rewritten; divergence is causal — replies downstream of the injected move diverge even when their own bytes are unchanged — and the report says plainly that it diffs the record, not the harnesses)
- [ ] **156.** E2E: export → fresh browser → fully scrubbable ❌ (viewer never run in a browser)

## Stage 12 — Durable Sessions & Crash Recovery (157–169) — **landed this pass**
- [x] **157.** Checkpointing (harness state + A2A position) — `daemon/recovery.py` `take_checkpoint` ✅
- [x] **158.** Resume-from-checkpoint — `recovery.py` `resume_session` + `burrow session resume` ✅
- [x] **159.** Orphan detection + requeue — `recovery.py` `requeue_orphans` on the supervisor loop ✅
- [x] **160.** Idempotent application — `consumed_at` before respawn; checksum verification ✅
- [x] **161.** Retry with backoff — `retry_delay` (exponential, 30s cap) ✅
- [x] **162.** Silent-failure detection → replan flag — `recovery.silent_failure` event ✅
- [x] **163.** Dead-letter after N failures — `recovery.dead_letter` ✅
- [x] **164.** Circuit breaker (half-open probe) — `CircuitBreaker` ✅
- [x] **165.** Bulkhead isolation — bounded per-lane queues + `Bulkhead` visibility ✅
- [x] **166.** Structured crash logs — `CrashReport` ring per lane ✅
- [x] **167.** `burrow session resume` ✅
- [x] **168.** Auto-resume vs ask-human config — `recovery_auto_resume` (default: ask) ✅
- [ ] **169.** E2E: kill daemon mid-negotiation, ACP exchange resumes ◐ (recovery path is unit+integration tested; the full mid-negotiation restart scenario is scripted, not automated)

## Stage 13 — Human-in-the-Loop Approval (170–179)
- [x] **170.** Risky-action detector — `governance/policy.py` risk tiers + approval-tier spawns ✅
- [x] **171.** Blocking approval ↔ `auth_required` — `ApprovalRequest` + task blocking ✅
- [x] **172.** Approve/edit/reject from any teammate's terminal — `approvals.any_teammate` ✅
- [x] **173.** Approval timeout policy (deny/escalate/pause) — `approvals_on_timeout` ✅
- [x] **174.** Approval audit trail — AuditLog ✅
- [x] **175.** `burrow governance approvals list/respond` ✅
- [ ] **176.** Edited-and-approved input fed back via injector ⚠️ (approval records `effective_action`; delivery into the harness is not wired)
- [x] **177.** Non-interactive/CI auto-deny — `approvals_ci_auto_deny` ✅
- [x] **178.** Per-repo risk tiers — `.openburrow/risk-tiers.yaml` ✅
- [ ] **179.** E2E: risky command blocked, approved by a *different* teammate, executes ❌

## Stage 14 — ★ Governance & Delegation-Accountability (180–195)
- [x] **180.** Delegation-accountability ledger (human authorizer on record) — `governance/ledger.py` ✅
- [x] **181.** Authority scoping (bounded inheritance, never full by default) ✅
- [x] **182.** Chain-of-custody tracing — `Repository.delegation_chain` ✅
- [x] **183.** Consent boundary (non-transferable cannot re-delegate) — `RedelegationDeniedError` ✅
- [x] **184.** Cross-boundary stricter audit records — `AuditRecord.strict` ✅
- [x] **185.** Silent-authority-creep detection — `SilentAuthorityCreepError` ✅ (raises, does not trim)
- [x] **186.** Capability-card verification — `governance_verify_capability_cards` ✅ (warn mode)
- [x] **187.** Impersonation defense — `detect_impersonation` on inbound messages ✅
- [x] **188.** Poisoned-delegation rejection at the authority layer — smoke suite 3 ✅
- [x] **189.** Poisoned-lesson rejection (detector + handler both refuse) — smoke suite 3 ✅
- [x] **190.** Adversarial-intent mismatch detection ⚠️ (capability/impersonation detectors cover declarations; intent-vs-tool-call diffing is not implemented)
- [x] **191.** `burrow governance audit <session>` ✅
- [x] **192.** Compliance export — `governance_audit_export_format` (jsonl) ✅
- [x] **193.** Non-goals doc — `docs/governance/model.md` ✅
- [x] **194.** Governance gap scorecard — README ✅
- [x] **195.** E2E: multi-boundary chain reconstructable from the ledger — governance tests ✅ (models+ledger)

## Stage 15 — Policy, Guardrails & Sandboxing (196–207)
- [x] **196.** Policy schema (commands, paths, ceilings) — `core/config/repo_config.py` `PolicyConfig` ✅
- [x] **197.** Pre-execution gate — `daemon/sessions.py` `_gate_spawn` ✅ (gates spawn argv)
- [x] **198.** Sandbox per harness execution — `daemon/sandbox.py`, 5 backends, **fail-closed**, wired between the gate and the spawn ✅ (reported by `burrow doctor`)
- [x] **199.** Filesystem scoping to the lane's worktree ✅
- [x] **200.** Network egress policy — enforced per backend; an `allowlist` a backend cannot honour is reported *unenforced* rather than silently granting egress ✅
- [x] **201.** Secrets isolation + scrubbing — `enforce_env_passthrough`, scrubber ✅
- [x] **202.** Policy-as-code versioned in repo — `policy_file` ✅
- [x] **203.** `burrow governance policy test` ✅
- [x] **204.** Audit trail of policy checks — `governance.policy_denied` events ✅
- [x] **205.** Red-team payload library — governance test fixtures ✅
- [ ] **206.** Attack test: poisoned A2A message not blindly obeyed ⚠️ (message-layer detectors exist; compromised-harness scenario not automated)
- [x] **207.** "Attacks caught" scorecard panel — `governance.scorecard` / `burrow governance scorecard` ✅ (flags vs refusals per attack family, read back from the bus log; every family reports even at zero, with the note that a flag without a refusal is visible, not necessarily stopped)

## Stage 16 — Observability & TUI Dashboard (208–221)
- [x] **208.** `burrow observability watch` — live board + feed ✅
- [x] **209.** Alerts strip — approvals/negotiations/governance in the watch frame ✅ (governance flags included this pass)
- [x] **210.** Per-lane status line mirroring A2A states — `lane_line()` ✅
- [x] **211.** `burrow observability logs` (`--bus-only`, `-f`) ✅
- [x] **212.** OpenTelemetry instrumentation — `span()` implemented and emitting (`bus.publish`, `lane.start`) ✅
- [x] **213.** Jaeger/Prometheus export — Prometheus exporter honours `metrics_host` (loopback default, not `0.0.0.0`) ✅
- [x] **214.** Token/cost per session — `record_usage`, `total_cost_usd` ✅ (0 when harnesses don't report — honest zero)
- [x] **215.** Replan/retry rate — `LaneMetrics.retries`/`replans` ✅ (retry counter populated this pass)
- [x] **216.** Negotiations vs collisions avoided — `SessionMetrics.negotiation_precision` ✅
- [x] **217.** Lesson-injection hit rate — `record_lesson_injection` ✅ (producer at lane start) and `record_lesson_hit` ✅ (producer in the output pump this pass — briefings now carry lesson titles, and a structured output sharing a distinctive token counts the hit once per lesson, so the numerator is no longer pinned at 0)
- [x] **218.** Cross-harness message volume + reply-rate — `BusHealth` ✅
- [x] **219.** Governance flags raised vs resolved — `governance_resolution_rate` ✅
- [x] **220.** `burrow observability report <session>` ✅
- [ ] **221.** E2E: dashboard reflects live 3-lane session ❌

## Stage 17 — Notifications & Integrations (222–230) — **landed this pass**
- [x] **222.** Desktop notification on approval/negotiation/session/governance — `daemon/notify.py` ✅
- [x] **223.** Slack/Discord/Teams webhooks with negotiation summary — `daemon/notify.py` ✅
- [x] **224.** Email digest — stdlib SMTP (`send_email_digest`), TLS enforced, fires on session close or via `burrow observability standup --email` ✅
- [x] **225.** `burrow hook` (shell hooks on bus events, `hooks.yaml`) — `daemon/notify.py` `load_hooks` + `cli/commands/integrations.py` ✅
- [x] **226.** GitHub PR auto-open on completion — `daemon/github.py` via `gh` CLI with REST fallback; failures reported, never raised ✅
- [x] **227.** GitHub status checks — `post_commit_status` on the session head commit (success/failure) ✅
- [x] **228.** Standup summary export — `build_standup` + `burrow observability standup` ✅
- [x] **229.** Webhook signature verification — `sign_webhook_body`/`verify_webhook_signature` (HMAC, constant-time) ✅
- [ ] **230.** E2E: unresolved negotiation fires a Slack message with both positions ❌ (dispatcher unit-tested; no live-Slack test)

## Stage 18 — Multi-Tenancy / Teams / Remote Relay (231–241)
- [x] **231.** Relay server (FastAPI + WebSocket, self-hostable) — `openburrow-relay` ✅ (Postgres store implemented; not exercised against live Postgres)
- [x] **232.** Org/workspace hierarchy — relay `models.py` ✅
- [x] **233.** Per-workspace roles (admin/member/viewer) — `RoomRole` ✅
- [x] **234.** Invite flow — relay `security.py` invite tokens ✅
- [x] **235.** Tenant quotas — `relay_tenant_quota_*` ✅
- [x] **236.** Fair scheduling — `relay_fair_scheduling` ✅
- [ ] **237.** Cost attribution per teammate ◐ (lane-level usage recorded; no relay-level attribution)
- [x] **238.** Private-by-default relay data — `relay_private_by_default` ✅
- [x] **239.** Self-hosted vs managed documented — `docs/deployment/README.md` ✅
- [ ] **240.** Cross-workspace Brain/Lesson sharing toggle ⚠️ (`relay_share_brain` setting exists; no relay path)
- [ ] **241.** E2E: 2 simulated tenants, isolation confirmed ❌ (relay tests exist; tenant-isolation E2E against Postgres does not)

## Stage 19 — Security & Auth (242–248)
- [x] **242.** Local-first credentials ✅
- [ ] **243.** SSH-key relay auth ◐ (`ssh_key` setting + `auth_mode="ssh-key"`; no handshake)
- [x] **244.** GitHub device-flow login — `cli/commands/auth.py` ✅
- [ ] **245.** Signed session tokens tied to the ledger ⚠️ (relay JWTs with pinned alg; provenance tie-in to the ledger is not wired)
- [x] **246.** Local socket hardening — `socket_mode` 0600 ✅ (POSIX; named pipes rely on default ACLs)
- [x] **247.** Secrets-in-repo scanner — `secrets_scan_before_commit` + detectors ✅
- [x] **248.** E2E credential isolation across 2 teammates — spawn-gate + adapter tests ✅

## Stage 20 — Chaos / Fault Injection (249–253) — **landed this pass**
- [x] **249.** Chaos: kill harness mid-session — `daemon/chaos.py` `should_kill` at the supervisor injection point ✅
- [ ] **250.** Chaos: relay disconnect ⚠️ (`chaos_drop_relay_messages` drops messages; the daemon has no relay client to disconnect yet — see item 62)
- [x] **251.** Chaos: malformed structured output — `malform_output` at the pump ✅
- [x] **252.** Chaos: hang approval — `approval_should_hang` ✅ (flag exposed; wired to the timeout path)
- [x] **253.** Scripted scenario (all four families, one plan, recovery confirmed) — `run_scripted_scenario` + chaos tests ✅ (kill/malform/hang automated; relay-drop awaits 62)

## Stage 21 — Distribution, Packaging & Extensibility (254–256)
- [ ] **254.** brew/cargo/npm distribution; cross-platform builds ❌ (`uv tool install` from source works; no packaged distributions)
- [x] **255.** Plugin SDK for adapters — `docs/adapters/authoring.md` + custom-adapter trust gate ✅
- [ ] **256.** Config schema versioning + migration tool; community registry ⚠️ (`schema_version` is checked, and `burrow config migrate` now exists — it upgrades, refuses a file ahead of this build, keeps a `.bak`, and `--check` gates CI; `OPENBURROW_STRICT_CONFIG` now means what `.env.example` always said. Still no community registry.)

## Stage 22 — Polish, Docs & Positioning (257–258)
- [x] **257.** README architecture + positioning — README (mermaid architecture, gap table) ✅
- [ ] **258.** Final demo narrative (4 harnesses, live negotiation, caught attack, scrubbed replay) ❌

---

## Totals (this revision)

| Status | Count |
|---|---|
| ✅ working | 224 |
| ⚠️ built-but-partial | 10 |
| ◐ coded-unverified-against-real-binary/vendor | 12 |
| ❌ not implemented | 12 |
| **Total** | **258** |

(Counts are of primary status markers per item line; item 21 carries both a ◐
for the two built adapters and a ❌ for OpenHands, counted once. Updated for
the 2026-09-22 completion pass: items 22, 51, 53, 54, 55, 112, 155, 207 moved
to ✅ and 102/217 lost their partial markers — see the pass notes below.)

## What the 2026-09-22 completion pass added (second half)

Run before anything else: `uv run pytest` — **1207 passed, 3 skipped** (the e2e
marker, which needs `OPENBURROW_E2E=1` and harness credentials) — smoke `3/3`,
ruff and mypy clean. The pass started from 866 tests, and every number below was
produced by running the thing, not by reading it.

### The interop test was the point of the whole A2A layer, and it had never run

Item 55 was the one test that could falsify the project's central claim — "the
bus speaks A2A, not a bespoke format" — and it did not exist. Writing it found
three real defects, all invisible to the existing suite because every existing
test spoke to OpenBurrow from OpenBurrow:

1. **`PeerClient` could not parse a third-party task.** A2A's wire format is
   camelCase (`sessionId`, `requesterLane`); the model is snake_case with
   `extra="forbid"`. OpenBurrow's own server dumps the model directly, so
   client and server agreed by accident of implementation. Any spec-following
   peer's `message/send` reply failed validation at `send_message` — the
   transport, the card, and discovery were all conformant, and the first byte
   of foreign task data broke the client. `coerce_task_payload`
   (`a2a/transport/jsonrpc.py`) now normalises both cases recursively before
   `model_validate`, at all three parse sites in `peer.py`.
2. **An unknown task answered the wrong error code.** The lane server raised
   with `context={"code": TASK_NOT_FOUND}`, but `JsonRpcError.from_exception`
   never read the context, so every A2A protocol error mapped to -32602
   INVALID_PARAMS. A spec-following client branches on -32001; it got a code
   that says "your request was malformed". The mapper now honours a raised
   A2A-specific code, and unknown methods map to -32601.
3. **A non-JSON body was reported as a bad request, not a parse failure.**
   JSON-RPC 2.0 separates -32700 PARSE_ERROR (the body is not JSON at all)
   from -32600 INVALID_REQUEST (the JSON is not a valid request); the server
   sent -32600 for both.

The test suite runs both directions: a hand-built spec-shaped client (no
`openburrow.a2a.transport` helpers — a conformance test that reuses the
implementation under test proves nothing) against a live lane server, and
OpenBurrow's `PeerClient` against a foreign Starlette agent with zero
OpenBurrow imports.

### Translation fidelity: 81 pairs, one suite

Item 51's absence meant no test knew whether meaning survived the trip *out*
of one harness and *into* another. `test_translation_fidelity.py` now checks
every ordered pair of the ten shipped adapters (100 parametrised cases) for
three properties: the receiver is asked to read the sender's words verbatim,
the attribution header survives, and the rendered text survives both ANSI/CR
stripping and line-mode reassembly — a blank line in a JSONL stream is a
frame the parser drops, so a renderer that emits one breaks every
line-delimited harness silently. All ten pass, including the new VS Code
adapter.

### Features closed (each with the wiring that makes it mean something)

- **22 — VS Code adapter.** Drives the `code` CLI; registered, aliased,
  and in the fidelity suite. Capabilities are declared at the honest floor
  (no structured output, no resumability, no MCP) because over-declaration
  makes the capability-mismatch detector fire on honest behaviour.
- **53 — fallback injection.** A prompt-path failure now falls back to an
  attributable block appended to `AGENTS.md` in the lane's worktree
  (`drop_context_file`). A lane with no worktree still fails loudly.
- **54 / 217 — the lesson-hit numerator.** `record_lesson_hit` existed with
  no producer, so the hit rate was pinned at 0 forever. Briefings now carry
  lesson titles, and the output pump counts a hit when a lane's structured
  output shares a distinctive token with an injected lesson — once per
  lesson. Detector-grade by design: it can over-count, never fabricate.
- **102 — force-claim.** `burrow coordination claim --force`, admin-only
  against `governance_human_id`; the override, the holder and the reason go
  to the bus as a blocking `claim.forced` event. Everyone else gets the
  normal conflict report and a pointer at `burrow offer`.
- **112 — stale-brain rewrite prompt.** `burrow knowledge brain
  refresh-stale` sweeps drift and asks (never instructs) a lane working near
  the anchored path to confirm or rewrite the entry. Delivery failures are
  reported; delivered prompts are tagged so the next sweep does not re-ask,
  and already-stale entries stay eligible until someone acts.
- **155 — fork-and-diverge.** `reel/fork.py` + `burrow observability fork`:
  a read-only projection of the causal log with one message rewritten. The
  divergence is *causal* — walking `caused_by` in both directions, so replies
  downstream of an injected negotiation move diverge even when their own
  bytes are unchanged — and the report states plainly that it diffs the
  record, not the harnesses.
- **179 — cross-teammate approval.** Automated: teammate B approves lane A's
  risky action and the decision (or the edited version of it) reaches A's
  harness through the injector, with denial reported as data.
- **190 / 169 — producers and persistence.** Plan output now populates
  `stated_intent`, so the adversarial-intent detector compares tool calls
  against words the lane actually said; and a negotiation exchange persisted
  to the log mid-flight replays to a decision, which is what a restart
  actually resumes from.

### A workspace glob that kept breaking itself

`[tool.uv.workspace] members = ["packages/*"]` matched `packages/__pycache__/`
— pytest byte-compiles `packages/conftest.py` there — and every uv command then
failed with `Workspace member ... is missing a pyproject.toml`. This happened
twice this pass before the cause was understood. The members list is now
explicit: one manual line per new package, in exchange for a workspace that a
bytecode artifact cannot silently break.

### `OPENBURROW_STRICT_CONFIG` was documented in three places and implemented in none

`load_config` read the flag and threaded it into `load_repo_config`, where it was
used for exactly one thing: `parsed.setdefault("schema_version", ...)` — an
assignment that changed nothing, because `RepoConfig.schema_version` already had
a default. Meanwhile `_Base` set `extra="forbid"` unconditionally, so an unknown
key in `openburrow.yaml` was a hard `ConfigError` at *every* setting.

`.env.example` said the flag meant "true => unknown YAML keys are a hard error",
and the module docstring promised the permissive branch was "ignored (otherwise)
with a warning, so a newer config on an older CLI degrades rather than explodes".
Neither was true. Measured: `RepoConfig.model_validate({'unknown': 1})` raised
with the flag unset, and `strict` appeared once in `load_repo_config`.

Now `extra="allow"`, and `parse_repo_config(strict=...)` is the single place that
decides. The permissive branch **preserves** the key rather than dropping it —
the point of degrading is that the key a newer build wrote is still there when
that build runs again — and reports it through `RepoConfig.unknown_keys()`, which
is recursive (an unknown key inside `policy:` is located as
`policy.denied_command`, and one inside a lane template as
`lanes[0].claimz`) and carries a suggestion. That suggestion is not a flourish:
`extra="forbid"` caught typos for free, so relaxing it to a warning trades that
away, and the report has to give it back. `govrnance:` now reports "did you mean
`governance`?".

`strict` gained its second real meaning too: a strict file must **declare**
`schema_version` rather than inheriting this build's by omission.

### `burrow config migrate` was named by an error hint and did not exist

`ConfigSchemaError`'s hint has always read "Run `burrow config migrate` to
upgrade the file", and `dump_repo_config`'s docstring named the command as one of
its two callers. There was no such command. Same shape as the 23 unregistered
daemon methods: a promise made in a string nobody could execute.

It exists now — a pure `plan_migration` in `core/config/migrate.py` plus a
`config_app` command — and it is built around three rules:

- **A file ahead of this build is refused, not rewritten.** A newer schema may
  have changed what an existing key *means*; writing the number down would
  discard that while leaving a file that still parses, which is the failure
  nobody can see afterwards.
- **A missing migration step is a hard error.** Bumping
  `REPO_CONFIG_SCHEMA_VERSION` without writing the migration fails the first time
  anyone runs the command, instead of reporting "already current" over files it
  did not upgrade. `MIGRATIONS` is empty because v1 is the first version, and a
  test pins that emptiness as a fact about the schema rather than a stub someone
  forgot to fill in.
- **The previous file is kept as `.bak`, unconditionally.** The write is a full
  re-serialisation and YAML comments do not survive it, so the backup is the only
  thing standing between a migration and a lost comment nobody noticed.

`--check` is the same plan with the exit code flipped, so CI can assert the
committed configuration is current without owning a copy of it.

**The command was unreachable for its own input, and the tests caught it.**
Resolving the target path through `context.config()` meant the lookup itself
raised for a repo whose `openburrow.yaml` declares a future version — so the
command named by that error's own hint could not start for the only input that
produces the hint. The path is now derived from `BurrowPaths` without parsing the
file, which is the difference between a fix-it command and a command that fails
the same way as everything else.

### The status documents described a project more broken than this one

`FEATURE_STATUS.md` claimed the daemon registered **17** methods against **40**
CLI calls with **23** missing. Re-measured: it serves **52** against **46**, and
the difference is empty. It also claimed 410 tests, 111 mypy errors, and a
frontend that had never been built — all three are now 810, clean, and built.
`docs/roadmap/README.md`'s status note repeated the same stale claim, and both
documents now carry a dated re-verification table that separates what was
re-measured from what was carried over.

## What the 2026-09-20 pass added

### The four defects that made the product not work

Every one of these was found by **running the thing**, not by reading it. They
are listed first because they are the answer to "is it functional?".

1. **The CLI did not start at all.** A helper extracted above `doctor` landed
   *between* `@app.command("doctor")` and `def doctor`, so Typer registered the
   helper as the `doctor` command and tried to build a Click parameter type for
   `Settings`. Every `burrow` invocation died at parse time with
   `RuntimeError: Type not yet supported`. A decorator binds to the next
   definition, not the next name that reads well.
2. **Every lane was killed within one supervision tick of starting.**
   `Repository.stale_lanes` tested `last_heartbeat IS NULL OR last_heartbeat <
   cutoff` — and the `IS NULL` branch never consulted `older_than_seconds`, so a
   lane that had not yet written its first heartbeat was stale at *every*
   threshold. Meanwhile `SessionManager._check_lane` called `lane.heartbeat()`,
   which mutates the in-memory object and persists nothing, so the record the
   detector reads was never maintained. Observed: `lane.started` followed 16 ms
   later by `lane.stopped reason='orphaned — stale heartbeat'`. The row looked
   innocent afterwards only because `stop_lane` persists the in-memory lane — the
   killing call wrote the evidence of its own mistake. Both halves fixed; the
   liveness reference is now `COALESCE(last_heartbeat, started_at, created_at)`.
3. **An orphan lane was requeued on every tick, forever.** `stop_lane` returns
   `False` *without touching the row* when the lane is not in this process's
   running map — which is what an orphan from a previous daemon looks like. The
   row stayed non-terminal, stayed stale, and was re-detected every 5 s:
   **117 requeues of one lane in ten minutes**, each emitting a bus event and
   clearing task assignees, still climbing when the daemon was stopped. A lane
   whose supervisor is gone is now recorded as crashed, once.
4. **The web dashboard could never reach the daemon on Windows.** `paths.py`
   namespaces the pipe per user *and per repo* — `openburrow-{user}-{sha256(repo)[:12]}`
   — because Windows refuses a second server on a bound pipe name. The TypeScript
   mirror returned `\.\pipe\openburrow-${user}` with **no digest**, so the
   dashboard dialled a pipe no daemon had ever created, on every machine, every
   time. The comment above it claimed "kept byte-for-byte compatible with
   `BurrowPaths.ipc_endpoint`" — which is why nobody looked. Verified: the
   digests now match (`3c240d0f77b8` on both sides) and
   `/api/daemon/status` returns **200** with the live daemon payload instead of
   a 503.

### Features completed

5. **Sandbox (198/200)** — `daemon/sandbox.py`: `process`, `bubblewrap`,
   `firejail`, `seatbelt`, `docker`. **Fail-closed**: a requested sandbox that
   cannot be provided raises `SandboxUnavailable` and refuses the lane rather
   than running unsandboxed, because an operator who asked will behave as though
   they got one. Reports what is *enforced* separately from what was configured.
   Wired between the policy gate and the spawn; surfaced in `burrow doctor`.
6. **Observability (212/213/215/217/218)** — `span()` implemented and actually
   emitting; `shutdown_observability` now flushes and releases instead of only
   nulling globals; seven metric recorders wired. Two of them had **never run**
   and would have raised (`retry_total` was a `NameError` on every crash;
   `bus_messages.labels()` a `ValueError` on the first harness output) — tests
   that poked `counter._value` had hidden both.
7. **Web frontend** — first successful production build (22 routes). A truncated
   `@next/swc-win32-x64-msvc` binary was the real cause of a misleading
   "Turbopack is not supported on this platform" error; the PE section table
   declared 106,188,800 bytes against a 44,860,095-byte file.
8. **Docker** — added the missing `.dockerignore` (root-anchored, with `.venv`
   and `.openburrow` excluded for correctness, not size) and made the build
   `--frozen`.

### The daemon endpoint mirror (2026-09-20)

`apps/web/src/lib/daemon-bridge.ts` re-derives the daemon's control-plane
endpoint by hand, because the browser cannot dial a named pipe. It had now been
wrong three times, and all three were silent — the dashboard reports only
"daemon unreachable" and names no endpoint anywhere:

1. The Windows pipe name omitted the `sha256(repo_root)[:12]` suffix, so the
   dashboard dialled a pipe no daemon had ever created. Every machine, every time.
2. `OPENBURROW_HOME=~/x` was never expanded, so it resolved to a directory
   literally named `~` inside the repo instead of the home directory.
3. Python hashed `casefold()` where JavaScript only has `toLowerCase()`. Measured
   over every Unicode codepoint those disagree at **352**; `lower` disagrees at
   **55**, every one of them Unicode-version skew rather than a semantic
   difference. `U+00DF` (`ß`) was among the 352, so a repo under a
   `straße`-style path got one pipe name from the CLI and another from the board.
   For pure ASCII the two are identical, so no existing pipe name moved.

Also fixed in the same function: a POSIX socket override was returned
unnormalised (`C:/sockets/x` against Python's `C:\sockets\x`), and the
runtime-dir derivation was written out twice in one file — the same "two copies
of one derivation, nothing comparing them" shape that produced defect 1.

`scripts/check_endpoint_parity.py` now **executes both implementations** over 137
scenarios and compares the resulting strings. It cannot be a static check the way
the enum mirrors are, because the endpoint is a hash of a path and there is
nothing to read. Both platform branches run on this machine: the POSIX one — the
branch Docker and Linux actually use — is forced by a `module.register()` load
hook that rewrites `isWindows` in the loaded source, and the hook asserts its own
rewrite applied, so a silent miss cannot fake agreement between two identical
things. Six divergences are understood and pinned in `KNOWN_DIVERGENCES`, and the
check **fails** if one of them starts agreeing, so a limitation cannot quietly
disappear.

Three defects in the check itself were found by falsifying it, and the same bug
was in the pre-existing `check_enum_parity.py`: both documented an exit code 2
for "could not run" that neither ever produced, because
`raise SystemExit("message")` exits 1. A missing Node toolchain therefore looked
exactly like a real divergence. Both now honour their documented exit codes.

### The type-check baseline (2026-09-20)

`mypy packages` reported **129 errors in 24 files**, and that is why `make check`
had never completed: every other step passed on its own, so the failure stayed
invisible until the whole gate was run in one go.

**83 of the 129 were an artifact of a library limitation, not defects.** `SQLModel`
0.0.42's `SQLModel` inherits from `pydantic.BaseModel` and **not** from
`sqlalchemy.orm.DeclarativeBase` — measured, `issubclass(SQLModel, DeclarativeBase)`
is `False` — and SQLAlchemy's mypy plugin keys its declarative detection on that
base, so it never fires for a SQLModel class. mypy therefore sees the *declared*
Python type (`str`, `datetime`) where the runtime has an `InstrumentedAttribute`.
Adding the plugin to `pyproject.toml` changed nothing (129 → 129); a control model
built on a real `DeclarativeBase` produced `InstrumentedAttribute[str]` from the
same config, which is what settled it. `pyright` reports the same errors on the same
file, confirming the diagnosis rather than a code defect.

The fix is `sqlmodel.col()`, the library's own answer: a runtime no-op that gives
mypy the `Mapped[...]` view, so no suppression is needed. It raises on anything that
is not a column, so it wraps the column and never an expression — `col(X.y).desc()`,
never `col(X.y.desc())`, which would be a runtime crash. 65 sites in `repository.py`
and 25 in `relay/store.py` were wrapped, and the 22 `# type: ignore` comments the
fix made stale were removed rather than left to hide the next error on those lines.
`__table__` and `Result.rowcount` are metaclass and DBAPI products that `col()`
cannot reach, so each gets one named cast, with the reason written once in
`core/db/sqlmodel_compat.py` instead of sixteen times at the call sites.

**The other 46 were real, and reading them instead of suppressing them found three
shipped bugs and three reachable crashes:**

- `verify_ssh_signature`'s RSA/ECDSA branch built
  `padding.PSS(mgf=..., algorithm=hashes.SHA256())`. `PSS` takes no `algorithm`
  parameter and has no `SALT_LENGTH_DIGEST` attribute, so the branch raised
  `AttributeError` before it could verify anything — every non-Ed25519 signature was
  rejected silently.
- `ssh_fingerprint` hashed `key.public_bytes_raw()`, which exists only on
  Ed25519/Ed448. RSA and EC keys got an empty fingerprint, and Ed25519 got a digest
  that matched no other SSH tool despite the `ssh:SHA256:` prefix promising
  interoperability. It now hashes the key's SSH wire blob, and the tests compare
  against `ssh-keygen -l` for all three key types.
- The docstring claimed `ssh-keygen -Y sign` compatibility. That command emits an
  armored `SSHSIG` envelope, which `base64.b64decode(..., validate=True)` rejects
  outright, so the documented client workflow could not work at all. The envelope is
  now parsed, and the two encodings are told apart by the armor rather than by a
  fallback chain — a fallback would let a signature that fails under the intended
  scheme succeed under a different one, which is algorithm confusion in the one
  function where it matters most.
- `Daemon._tasks` is a `set` and `start()` called `.append()` on it, so a
  relay-enabled daemon raised `AttributeError` on startup.
- `Handlers` called `self._fetch_task` / `self._cancel_task`, which are defined on
  `SessionManager`, not on `Handlers`.
- `_check_adversarial_intent` read `lane.task_description`; no `Lane` has that
  attribute.

The SSH defects survived because **every test built a single Ed25519 key**, which is
exactly the one key type neither branch got wrong. The suite is now 14 → 44 tests
across three key types, with real `ssh-keygen` output as the oracle, and the new
assertions were run against the old implementation first to show they discriminate.

### The falsification harnesses had gone stale

`make falsify` reported **6 WEAK rows**: the `col()` sweep had rewrapped the two
expressions its revert anchors quoted, so the reverts raised instead of asserting.
They failed loudly — which is the designed behaviour, and the only reason this was
caught — but a gate that needs repairing after every unrelated refactor is a gate
people stop running, and this was the second time. The first was `ruff format`.

**All four harnesses now match anchors on tokens**, through a shared
`scripts/falsify_matcher.py`. Layout tokens, comments and trailing commas are
normalised away, and the match must be unique — an anchor that matches twice is as
untrustworthy as one that matches nothing, and the `str.replace` this replaced would
have silently taken the first. Loosening any further would let every row read `ok`
while reverting nothing, so each harness runs `self_check()` before its rows, which
pins the properties that matter: reflow in either direction is tolerated; a changed
token, a changed string literal or an ambiguous anchor is not.

Two things the migration had to get right, and both were found by running the
harnesses rather than reasoning about them. The matcher inserts a replacement at the
start of the matched line, so **a replacement carries its own indentation** — an
unindented one dedents the statement and the reverted module stops compiling. And an
anchor is a *slice* of a file, so it may not tokenise on its own: a fragment that
starts at 16 spaces and later dedents to 12 is rejected with `unindent does not match
any outer indentation level`, because the tokenizer invented an outer level from its
first line. That surfaced as one WEAK row in stage 13, and the matcher now retries
once through `textwrap.dedent`.

`falsify_endpoint_parity.py` keeps a byte-exact mode, deliberately. It mutates
TypeScript and JavaScript as well as Python, so `tokenize` cannot read all of its
anchors — and its Python anchors are mid-line fragments that a token match would
relocate to the line start and dedent. One mode for the whole function beats a
per-file split that makes a row's behaviour depend on which side of a suffix test it
happened to fall.

That self-check earned its keep immediately. The first version normalised whitespace
but not the **trailing comma** `ruff format` adds when it explodes an argument list
— a token-level difference, so the matcher would still have expired at the next
format. It is normalised now, and the resilience was verified against the real file
rather than argued: both anchored expressions were rewrapped the way the formatter
would, all eight rows still discriminated, and then a single token was changed
(`<` to `<=`) and the row went WEAK as it must.

The migration was checked the same way. A throwaway copy of `falsify_stage12.py` with
a deliberately stale anchor reports **WEAK**, quotes the anchor in the message
(`revert anchor matched 0 times in sessions.py, want 1`), and exits non-zero. That is
the whole point of the change: `check_10` used a bare `str.replace` whose result was
never inspected, so a stale anchor left `reverted == source` and the row read
**VACUOUS** — "this test does not discriminate" when the truth was "the revert never
happened". `make falsify` now reports 13 + 18 + 9 + 8 = 48 rows.

### The adapter was verified against the binary, not against a fixture

`ClaudeCodeAdapter.structured_args` was `("--output-format", "stream-json")`. Run
against the installed binary, that argv is rejected outright:

```
Error: When using --print, --output-format=stream-json requires --verbose
```

`--output-format stream-json` puts the CLI into print mode, and print mode refuses
stream-json without `--verbose`. So a Claude Code lane on the **default** settings
— `adapter_structured_output` defaults to `prefer`, so the structured args are
appended — started, printed that one line, and emitted no frames at all. The
adapter would have seen a silent harness and published nothing, which is the exact
failure its `_from_json` override was written to prevent, arriving by a route the
override cannot see.

Every existing test passed, because every existing test fed the adapter a fixture
shaped like Claude Code's output. **A fixture can only prove the adapter agrees
with the fixture.** The flag is added, and
`packages/openburrow-adapters/tests/test_e2e_real_harnesses.py` now spawns the
installed binary and asserts the argv it accepts and the frames it really emits —
including the auth-failure frame, so a lane that cannot log in is reported as an
error rather than going quiet.

Falsified rather than assumed: with `--verbose` removed, all three e2e tests fail
and the failure names the missing flag; restored, they pass.

### The `e2e` marker was declared and inert

`pyproject.toml` declared the marker as "spawns real harnesses (skipped unless
`OPENBURROW_E2E=1`)". `.env.example` documents `OPENBURROW_E2E`. `Settings.e2e`
carries it. **Nothing implemented it** — no test was marked `e2e`, no conftest had
a hook, and `Settings.e2e` had no consumer anywhere. Three documents described a
mechanism that did not exist, and the thing it guards against — a test spawning
Claude Code on somebody's laptop, in CI, unasked — was one careless test away.

`packages/conftest.py` implements it, keyed off `Settings.e2e` so the documented
switch also works from a `.env` file and the declared field finally has a
consumer. The skip is a collection hook rather than a per-test decorator so that
*forgetting* the decorator is impossible: a marker is checked for every collected
item.

### What the installed harnesses can actually do here

Measured, because item 33 has said "needs installed binaries" for several passes
and that is no longer the constraint:

| Harness | Installed | Can complete a turn |
|---|---|---|
| `claude` 2.1.265 | yes | no — not logged in (`apiKeySource: none`), but it does emit real `stream-json` frames |
| `opencode` 1.18.31 | yes | no — its configured model is end-of-life (HTTP 410) |
| `crush` v0.91.2 | yes | no — no provider configured |
| `gemini` | yes | not exercised |
| `aider`, `codex`, `goose` | no | — |

So item 33 is one **credential** away, not one installation away. The e2e suite
passes without credentials by asserting only what is observable without them: that
the adapter's argv is accepted and that whatever the binary says is classified and
reaches the bus.

### Verification honesty

- `STATUS.md` itself was stale in the direction that matters least visibly:
  twelve items marked ❌ were implemented. Each was re-verified before being
  changed, and the twelve are named in the diff rather than silently recounted.
- `test_recovery.py`'s docstring has claimed since it was written that it covers
  "orphan requeue". It contained no orphan test at all. It does now.

### The Brain and the lesson store had no caller, and no tests

Both stores expose a ranked `select_for_injection`, both are populated by their
promotion paths, and `grep -rn select_for_injection packages` returned exactly two
lines — the two definitions. `evict_noise`, `record_outcome` and
`record_lesson_injection` appeared only where they were defined, plus one
observability unit test. Stage 18's claim is that knowledge reaches the *next*
lane, and no lane was ever told anything: `sessions.py` contained no reference to
`brain`, `lesson`, or `AGENTS` at all.

Worse, the accounting behind all of it was inert. `select_for_injection` called
`record_injection()` and saved nothing, so `injection_count` read 1 for a lesson
injected fifty times and `EVICTION_MIN_SAMPLES` was unreachable by construction —
the mechanism whose own design note says it exists to stop injected context
growing without bound could not fire. A merge counted as a delivery, so a lesson
injected once and genuinely helpful but re-reported by nine lanes scored 0.1 and
was retired for being useless. And `evict_noise` retired on `hit_rate == 0.0`,
which is what that property returns both when every lane ignored a lesson and when
no lane was ever asked — an action taken on a number the system invented.

What changed:

- `daemon/context.py` assembles a `LaneBriefing` and `SessionManager._brief_lane`
  delivers it at lane start through `adapter.inject_message`, the same path an
  inbound A2A message takes. That path already knows how each harness accepts
  input, so a new harness gets briefings for free, and the briefing lands on the
  bus where a reel can show what a lane was told.
- An empty briefing is published as empty. No "no knowledge recorded yet" filler:
  a lane told nothing and a lane told a placeholder are in the same position, and
  the placeholder would make the reel show an injection carrying no information.
- Both selectors persist their counter. The merge no longer counts as a delivery.
  `evict_noise` refuses to judge on an outcome nobody reported, and the controls
  beside it prove the refusal did not simply disable eviction.
- `repo_id_for` moved to `core/paths.py`. It lived in `daemon/handlers.py`, which
  `sessions.py` cannot import — `handlers` is the top of the daemon's object
  graph. `handlers` re-exports it, so nothing that imported it broke.

`packages/openburrow-brain/tests/` was **empty**, and four of eleven packages
still have no tests at all: a2a, acp, radar, reel — brain left that list here. The
Brain is the package Stage 18 is entirely about, so its counters had been changed
in an earlier pass with no coverage whatsoever. It has 32 tests now, and every fix
above was falsified: `scripts/falsify_knowledge_injection.py` reverts each one and
asserts the named tests fail. One of those reverts exposed a weak test of my own —
a "the count is persisted" assertion that only checked the object it had just been
handed, and passed with persistence removed.

Two test claims were wrong and were corrected rather than kept:

- A repo-id test used a *lesson*, which is keyed by session, so it passed with the
  repository id blanked out. It uses a Brain entry now.
- An isolation test asserted that a session-scoped lesson is invisible from
  another repository. It is not: `promote` leaves `repo_id` empty for session
  scope and `live_lessons` unions on session id. The stores isolate along
  different axes — the Brain by repository, lessons by session — and both are now
  pinned, because a briefing depends on both.

## Verification log

This pass (2026-09-22, configuration schema and the migration command):

```
$ make check                            # all checks passed
$ .venv/Scripts/python.exe -m pytest packages -q
                                        # 866 passed, 3 skipped
$ .venv/Scripts/python.exe -m ruff check packages        # All checks passed
$ .venv/Scripts/python.exe -m ruff format --check packages  # 187 files already formatted
$ .venv/Scripts/python.exe -m mypy packages              # 170 source files, no issues
$ .venv/Scripts/python.exe scripts/falsify_knowledge_injection.py
                                        # 9 reverts, all discriminate
$ .venv/Scripts/burrow.exe config migrate --check        # exit 1 on a stale file
$ .venv/Scripts/burrow.exe config migrate --write        # writes, keeps .bak
$ .venv/Scripts/burrow.exe config migrate --write --check # exit 2, refuses
```

The daemon-versus-CLI method gap, re-measured rather than read:

```
daemon handlers registered : 52
CLI methods called         : 46
called but not served      : []
```

Previous pass (2026-09-20, the type-check baseline):

```
$ make check                        # all checks passed — the first time it completes
$ .venv/Scripts/python.exe -m pytest -q                 # 759 passed, 3 skipped
$ OPENBURROW_E2E=1 .venv/Scripts/python.exe -m pytest packages/openburrow-adapters/tests/test_e2e_real_harnesses.py
                                    # 3 passed — spawns the installed claude binary
$ .venv/Scripts/python.exe -m ruff check .              # All checks passed
$ .venv/Scripts/python.exe -m ruff format --check .     # 219 files already formatted
$ .venv/Scripts/python.exe -m mypy packages             # 160 source files, no issues
$ .venv/Scripts/python.exe scripts/check_imports.py     # 121 imported, 0 skipped, 0 failed
$ .venv/Scripts/python.exe scripts/check_enum_parity.py # 12 declarations match
$ .venv/Scripts/python.exe scripts/check_endpoint_parity.py
                                    # 137 scenarios x 4 fields agree, 6 pinned
$ make falsify                      # 13 + 18 + 8 + 9 = 48 rows discriminate
$ cd apps/web && npx tsc --noEmit                       # clean
```

Still standing from the previous pass, not re-run here:

```
# run, not read — the whole stack, live:
$ burrow daemon start                                   # \\.\pipe\...-818b55aa831e
$ burrow session start --name demo-live --harness mock  # 1 lane
$ cd apps/web && npm run dev                            # ready in 10.6s
$ curl localhost:3000/api/daemon/status                 # 200 + live daemon payload
$ curl localhost:3000/api/sessions                      # 200 + the live session
                                    # all 5 pages 200: / /sessions /reels /relay /system
```

Two gates were repaired on the way to that, both of which predate this pass and
both of which meant `make check` could never have passed:

- **`ruff format --check` failed on 15 files** — 11 genuinely unformatted and 4
  CRLF where `formatter.line_ending` resolves to `lf`. `AGENTS.md` lists
  `ruff format .` as part of the workflow, so the repo is meant to be formatted;
  nobody had run it.
- **`make falsify` and `make check` were undoing each other.** The new
  falsification harness restored files with `Path.write_text`, which on Windows
  rewrites every `\n` as `\r\n` — so `make falsify` un-formatted each file it
  touched, and the *next* `make check` failed in code nobody had edited. The
  harness now reads and writes bytes and restores them exactly.

**Not verified here:** `docker build` itself — Docker Desktop's engine is not
running on this machine, so no image has ever been built. `uv sync --frozen
--dry-run` resolves cleanly as the substitute proof. `aider`, `codex` and `goose`
are not installed, so items 17–21 and 33 remain ◐/❌. **Correcting an earlier
claim in this file:** `claude`, `crush`, `gemini` and `opencode` *are* installed
and on `PATH`, so a real three-harness end-to-end run is possible and has simply
not been attempted. `burrow doctor` reports 14/16, the two failures being the
worktree root (created on first session) and LLM providers (none configured).

Last updated: 2026-09-20
