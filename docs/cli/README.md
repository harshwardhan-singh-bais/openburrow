# CLI reference

`burrow` is the control surface. Most commands are thin wrappers over an IPC call
to the daemon. The workspace commands — `init`, `doctor`, `config`, `adapters`,
`version` — are daemon-free and work before anything has been started.

```bash
burrow [GLOBAL OPTIONS] COMMAND [ARGS]...
```

## Global options

| Option | Effect |
|---|---|
| `--json` | Machine-readable JSON on stdout. Errors are JSON too. |
| `--quiet`, `-q` | Only the essential line of output. |
| `--verbose`, `-v` | Debug logging on stderr. |
| `--no-daemon` | Never contact the daemon. Commands that need it fail instead of trying. |
| `--yes`, `-y` | Answer yes to confirmation prompts. |
| `--repo <dir>` | Operate on this repository instead of walking up from the cwd. |
| `--version`, `-V` | Print the version and exit. |

`--json` and `--quiet` are mutually exclusive. There is one output mode, so
accepting both would mean silently discarding one of the flags you typed.

## Exit codes

The reason to have more than one. A governance refusal and a configuration typo both
exit non-zero, but they are different events — the first is the system working, the
second is the system being set up wrong. Collapsing them into `1` would make a CI job
that asserts "no governance violations occurred" impossible to write.

| Code | Meaning | Error codes |
|---|---|---|
| `0` | Success | — |
| `1` | Unclassified failure | anything unmapped |
| `2` | Usage error | bad flags, missing command |
| `3` | Setup problem | `repo_not_initialized`, `config_error`, `config_schema_error` |
| `4` | Daemon lifecycle | `daemon_not_running`, `daemon_already_running` |
| `5` | Human needed | `approval_required`, `approval_timeout` |
| `6` | Governance refused | `authority_scope_violation`, `silent_authority_creep`, `redelegation_denied`, `impersonation_detected`, `policy_violation`, `injection_error` |
| `7` | Protocol failure | `a2a_illegal_transition`, `a2a_protocol_error`, `a2a_conformance_error`, `acp_negotiation_error` |
| `8` | Harness failure | `harness_not_found`, `harness_crashed`, `adapter_error`, `output_parse_error` |
| `9` | Not found | `session_not_found`, `lane_not_found`, `claim_conflict` |
| `130` | Interrupted | SIGINT |

An unmapped code falls back to `1` rather than guessing, so it is visibly generic
instead of silently masquerading as a governance refusal.

```bash
# a CI gate that means what it says
burrow session start --json > session.json
burrow observability report "$(jq -r .id session.json)" --json > report.json
test "$(jq -r '.governance.unresolved_flags' report.json)" = "0"
```

## Workspace

```
burrow init [--name NAME] [--force]
burrow doctor [--fix] [--json]
burrow version [--check]
burrow config show | validate | migrate [--write | --check]
burrow adapters list | health [HARNESS]
```

`init` writes `openburrow.yaml` and seeds `AGENTS.md`. It only writes lane templates
for harnesses that are **actually installed**, so the config never claims a capability
the machine does not have.

`doctor` checks in dependency order — Python, git, repo, config, paths, database,
adapters, protocols, then optional network — and stops reporting on a category whose
prerequisite failed, because a failure caused by an earlier failure is noise. `--fix`
repairs what can be repaired automatically and says what it could not.

`config migrate` upgrades `openburrow.yaml` to the schema version this build
understands. It **reports rather than rewrites** unless `--write` is given, because
the write is a full re-serialisation and YAML comments do not survive it; the
previous file is kept as `.bak`. `--check` is the same plan with the exit code
flipped, so a CI job can assert that the committed configuration is current.

It refuses a file that declares a version *newer* than this build rather than
writing the number down, because a newer schema may have changed what an existing
key means — and it derives the file's path without parsing it, so it still runs in
the repo whose config is the thing that is broken. That is the case it exists for:
`burrow config migrate` is what `openburrow.yaml` schema errors tell you to run.

Keys this build does not model are preserved and reported, not dropped. Set
`OPENBURROW_STRICT_CONFIG=true` to make them a hard error instead.

## Daemon

```
burrow daemon start [--foreground] [--no-wait]
burrow daemon stop | restart | status | health | logs
```

`start` detaches by default: it re-execs itself with `--foreground` and returns, so
both modes share one code path. `status` pings the daemon rather than reading the PID
file, because a stale PID file is exactly the case where the naive check lies — the
file exists, the process does not, and every subsequent command fails confusingly.

## Sessions and lanes

```
burrow session start [--name NAME] [--lanes SPEC | --harness H]
burrow session list [--all] | show [SESSION] | watch [SESSION] | close [SESSION]
burrow session resume [SESSION]
burrow session lane start SESSION --name N --harness H --role R
burrow session lane list SESSION | stop SESSION LANE
burrow session ask LANE "prompt" [--wait]
```

`ask --wait` is worth explaining: it is not a custom blocking call. The task moves to
`input_required` in the A2A lifecycle, and the command polls for the transition. The
reply-wait mechanic *is* the protocol, which means it works identically whether the
lane is local or on the other side of the relay.

## Coordination

```
burrow coordination take STEP | claim PATH | release PATH | claims
burrow coordination offer STEP TEAMMATE [--from L]
burrow coordination handoff STEP --to L [--force]
burrow coordination handoff-assign STEP --to TEAMMATE
burrow coordination plan show | edit | generate | diff
```

`take` versus `offer` is the split worth knowing:

- **`take`** — the step is unowned. First claim wins, no ceremony.
- **`offer`** — the step is already owned. This opens a real ACP exchange, because
  taking someone's work is a negotiation, not an assignment.

`handoff --force` records the override in the audit log with who did it.

## Governance

```
burrow governance audit [SESSION] [--delegation D] [--export PATH --format jsonl|csv|html]
burrow governance approvals list | respond ID --approve|--deny [--note TEXT]
burrow governance policy show | test --lane L --command "CMD"
```

`audit` reads only the immutable bus log, so a compliance export cannot contain
anything the operators could not see. `--delegation` traces a chain and shows what was
requested, what was held, and what was refused.

`policy test` dry-runs the gate without executing anything. The answer to "would this
be blocked" should not require trying it.

## Knowledge

```
burrow knowledge brain list [--path P] [--all] | add | retire ID | export | diff
burrow knowledge lessons list | retire ID | promote
```

`brain diff` compares the Brain against `AGENTS.md` and reports what would change, so
exporting is a reviewed operation rather than a surprise.

## Observability

```
burrow observability watch [SESSION] [--interval S] [--once]
burrow observability logs [--lane L] [--bus-only] [--follow] [--limit N]
burrow observability report [SESSION] [--json]
burrow observability standup [SESSION] [--email]
burrow observability message "TEXT" [--intent inform|propose|counter|...]
burrow observability export SESSION --output DIR [--sign]
burrow observability replay SESSION [--speed N] [--from SEQ]
burrow observability tui [--session S]
```

`watch` uses ANSI in-place refresh rather than a full TUI, so it works over any
terminal and degrades gracefully when piped into a log. `report` surfaces
`negotiation_precision` and per-lane `message_effectiveness` — a bus with high volume
and low effectiveness is expensive noise, and that is the number that tells you.

`replay` re-emits the append-only log in order. It cannot disagree with what happened,
because there is nothing else for it to disagree with.

`tui` needs `textual`. If it is missing you get a one-line message telling you how to
install it rather than an import traceback.

## Patterns

```bash
# start a session, watch it, and get a report — the common loop
burrow session start --name pair --lanes "alice:claude-code:implementer,bob:gemini:reviewer"
burrow observability watch

# what did governance refuse today?
burrow governance audit --export ./audit.jsonl --format jsonl
grep '"outcome": "denied"' ./audit.jsonl

# is this command going to be blocked?
burrow governance policy test --lane alice --command "git push --force"

# CI: fail if any governance flag went unresolved
burrow observability report --json | jq -e '.governance.unresolved_flags == 0' > /dev/null
```
