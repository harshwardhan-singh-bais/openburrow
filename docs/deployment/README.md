# Deployment

Three shapes, in increasing order of infrastructure.

| Shape | Needs | Use when |
|---|---|---|
| **Local** | Python 3.12+, git, `uv` | one developer, one machine |
| **Team** | the above plus a relay and Postgres | remote members, shared session history |
| **Air-gapped** | a pre-built environment | no network egress |

## Local

```bash
uv tool install openburrow

cd ~/code/my-project
burrow init
burrow doctor
burrow session start --name first --harness mock
```

State lives in `.openburrow/` inside the repository:

```
.openburrow/
├── .gitignore           # contains `*` — the runtime dir ignores itself
├── burrow.db            # bus log, sessions, lanes, tasks, audit (SQLite, WAL)
├── burrow.db-wal        # WAL sidecar; copy it with the database or lose writes
├── burrow.pid           # written while the daemon runs
├── casts/               # session reel recordings
├── checkpoints/         # resume points for `burrow session resume`
├── logs/                # daemon logs
├── reels/               # exported reel bundles
├── tmp/                 # scratch
└── worktrees/           # one git worktree per lane
```

On Windows the IPC endpoint is a named pipe rather than a file in this directory,
so nothing named `burrow.sock` appears.

You do not need to add `.openburrow/` to your own `.gitignore`: `burrow init`
writes a `.openburrow/.gitignore` containing `*`, so the runtime directory ignores
itself and your repository's `.gitignore` is left alone.

**Worktrees are the isolation boundary.** Each lane gets its own git worktree, so two
lanes editing the same file do not corrupt each other's checkout. They are created
under `.openburrow/worktrees/` and removed when the session closes.

**The database is a single file**, which makes it trivial to inspect, back up, or
attach to a bug report. Use `Database.backup()` rather than copying the file — copying
a WAL-mode database without its `-wal` sidecar produces a database missing the most
recent writes.

### Running the daemon as a service

The daemon is designed to be long-lived, so the CLI's import cost is per invocation
rather than per operation.

**systemd (Linux):**

```ini
[Unit]
Description=OpenBurrow daemon
After=network.target

[Service]
Type=simple
WorkingDirectory=/home/USER/code/my-project
ExecStart=/home/USER/.local/bin/burrow daemon start --foreground
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

**launchd (macOS):** a `LaunchAgent` plist with `KeepAlive` and the same
`--foreground` command.

**Windows:** a scheduled task at logon running `burrow daemon start --foreground`.
Detached spawn is supported, but a supervisor that restarts it is better.

`--foreground` in all three cases: the daemon should not detach when something else is
already supervising it, or you get two processes fighting over the PID file.

## Team

Adds the relay: a FastAPI service with Postgres, for remote members and shared session
history.

```bash
# the relay needs Postgres and a signing secret
export OPENBURROW_RELAY_JWT_SECRET="$(openssl rand -base64 48)"
export OPENBURROW_DATABASE_URL="postgresql+asyncpg://user:pw@host/openburrow"

openburrow-relay --host 0.0.0.0 --port 8787
```

### Production invariants are enforced, not documented

`Settings` refuses to start in production if any of these hold:

| Condition | Why it is a hard error |
|---|---|
| `OPENBURROW_RELAY_JWT_SECRET` unset | A relay with a default secret is not a relay with weak auth; it is a relay with no auth. |
| `OPENBURROW_ALLOW_INSECURE_HTTP=true` | Credentials and session content in plaintext. |
| `OPENBURROW_SANDBOX_NETWORK=allow` | Lanes unrestricted by default in a shared deployment. |
| `OPENBURROW_CHAOS_ENABLED=true` | Chaos flags inject failures. Never in production. |

The web dashboard has its own hard requirements in `docker/compose.prod.yml`, which
refuses to start without them:

| Variable | Why |
|---|---|
| `OPENBURROW_WEB_TOKEN` | The dashboard can start agents. Off loopback its API refuses every request without this bearer. Generate with `openssl rand -hex 32`, open `https://<host>/?token=<value>` once, and it becomes an HttpOnly cookie. |
| `OPENBURROW_WEB_ORIGIN` | Also becomes `OPENBURROW_WEB_ALLOWED_HOSTS`. Any other `Host` header gets a 421, which is what defeats DNS rebinding. |

These are startup errors rather than warnings because a warning in a log is a warning
nobody reads, and each of them is a security control rather than a preference.

### Reverse proxy

The relay speaks HTTP and WebSocket on one port. WebSocket upgrade must be forwarded.

**nginx:**

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 3600s;   # long-lived session sockets
}
```

Serve the dashboard over HTTPS only. Its auth cookie is `Secure` in production, and
`Strict-Transport-Security` is sent on every response, so plain HTTP will not log in.
Forward `Host` unchanged (as above): the host allowlist checks it.

`proxy_read_timeout` matters: the default 60s will drop a WebSocket that is idle while
a lane is thinking, and the client will reconnect — which looks like flapping.

### Database

There is **no migration command and no migration tree**. The relay creates its own
five tables on connect when schema auto-creation is enabled, which is what makes a
fresh database work. Its own `store.py` says so plainly: *"This is not a migration
system. A relay deployment that needs schema changes wants Alembic; this exists so a
fresh database works."* `alembic` is declared as a dependency of `openburrow-core`,
but no migrations have been written, so a schema change today means writing the
migration first.

The relay's database is **separate** from any daemon's local SQLite. It has its own
tenancy model and its own retention, and reconciling a relay's history with a
daemon's local log is not supported — that would create two sources of truth, which
[ADR 0004](../architecture/adr/0004-append-only-bus-log.md) exists to prevent.

## Containers

```bash
docker compose up            # relay + Postgres, for development
docker compose -f docker-compose.yml -f docker/compose.prod.yml up -d
```

Lanes can be run in containers for real isolation. This is the **only** mechanism that
gives genuine tool-level enforcement — see
[../protocols/mcp.md](../protocols/mcp.md#if-you-need-tool-level-control). The
governance layer constrains what a lane is *authorised* to do; a container constrains
what it *can* do. They are complementary, and the container is the one that holds when
a harness does not cooperate.

## Air-gapped

No network egress means three things need solving.

**1. Python and dependencies.** Build a wheelhouse on a connected machine:

```bash
uv export --format requirements-txt > requirements.txt
uv pip download -r requirements.txt -d ./wheelhouse
uv build --all -o ./wheelhouse
```

Then `uv pip install --no-index --find-links ./wheelhouse ...` on the target.

**2. LLM access.** The conflict judge and lesson classifier need a model. Point them
at a local runtime:

```bash
OPENBURROW_LLM_MODEL=ollama/qwen2.5-coder:32b
OPENBURROW_LLM_BASE_URL=http://localhost:11434
```

**Both features degrade without a model**, and the degradation is reported rather than
hidden. The Radar still detects deterministic file collisions — which is the majority
of its value — and `RadarStats.judge_coverage` reports `0.0` with
`semantic_available=False`, so a report cannot claim semantic coverage it did not
have.

**3. Distribution.** See [distribution.md](distribution.md) for the wheel,
npm, cargo, and Homebrew packaging paths. Python does not produce a single static binary
([ADR 0005](../architecture/adr/0005-python-not-rust.md)). Options, in order:

- `uv tool install` from a local wheelhouse — the supported path.
- A container image, if the target can run containers.
- PyInstaller or Nuitka — on the roadmap, with the caveat that a frozen build of an
  application that spawns arbitrary subprocesses needs real testing.

## Observability

OpenTelemetry is wired through the daemon. Set an OTLP endpoint and traces, metrics,
and logs export automatically.

```bash
OPENBURROW_OTEL_ENABLED=true
OPENBURROW_OTEL_ENDPOINT=http://localhost:4317
OPENBURROW_OTEL_SERVICE_NAME=openburrow
```

| Signal | What to watch |
|---|---|
| `bus_events` rate by type | A spike in `governance.flag` means something changed. |
| `lane.restarts` | Repeated restarts mean a harness is failing, not that supervision works. |
| `negotiation_precision` | Below ~0.5 means the Radar is crying wolf. |
| `message_effectiveness` | High volume with low effectiveness is expensive noise. |
| `judge_coverage` | Below 1.0 means the semantic Radar signal was partly absent. |

Prometheus scraping is available from the relay at `/metrics`.

## Notifications

`OPENBURROW_NOTIFY_*` configures Slack, Discord, Teams, SMTP, and GitHub. Notifications
fire on approvals requested, governance blocks, and session completion.

Keep them on the events a human must act on. A notification stream that includes
routine events gets muted, and a muted channel is worse than no channel because
everyone believes it is being watched.

## Health checks

| Check | Command | Expected |
|---|---|---|
| Daemon up | `burrow daemon status` | exit 0 |
| Environment | `burrow doctor` | exit 0 |
| Adapters | `burrow adapters health` | per-harness status |
| Protocols | `python scripts/smoke_test.py` | `3/3 suites passed` |
| Relay | `curl -f http://relay:8787/healthz` | 200 |

`scripts/smoke_test.py` is the one that matters. It stands up two real A2A servers,
does a real HTTP round trip, runs a real negotiation, and asserts the governance
invariants. It is fast enough to run as a deployment gate.

## Scale: how many agents and members were actually measured

The group-chat plan asks for two numbers rather than an assumed ceiling: the
largest number of lanes one machine handled, and a relay load test with 4–10
members. Both are measured, and a number that was not measured is written as
not measured.

### Lanes on one machine (measured)

Test: `packages/openburrow-daemon/tests/test_room_scenarios.py::test_scaling_lanes_start_and_chat`,
which starts N mock lanes in one room and checks unique A2A endpoints, per-lane
worktrees, and that one human message is delivered to all N. N comes from
`OPENBURROW_SCALE_N` (default 20).

| Machine | N | Result | Wall time |
|---|---|---|---|
| Windows 11, authoring laptop (2026-12-20) | 20 | passed | 17 s |
| same | 30 | passed | 20 s |
| same | 50 | passed | 32 s |
| same | 80 | **failed** — lanes did not all start within the test's 60 s budget | — |

So the honest figure for this machine is **50 lanes**; 80 is past its budget, not
proven impossible. Real harnesses cost far more per lane than the mock (process
memory and API latency), so treat 50 as a ceiling for the plumbing, not a
promise for five real Claude Code lanes on a small laptop. The resource brake
(`_resource_loop`) reports CPU and memory pressure and pauses new lane admission
rather than imposing a hidden count cap.

### Relay fan-out with 4–10 members

Script: `scripts/relay_load_test.py`. It needs a relay backed by Postgres
(anything in this guide) and its admin key:

```bash
python scripts/relay_load_test.py \
  --url http://127.0.0.1:8787 \
  --admin-key "$OPENBURROW_RELAY_ADMIN_KEY" \
  --members 6 --events 25
```

It creates a throwaway room, admits `--members` WebSocket members, has each
publish `--events` room events, and reports JSON with accepted vs delivered
counts, lost events, and p50/p95/max fan-out latency in ms. It exits non-zero if
any delivery is lost.

CI gate: `packages/openburrow-relay/tests/test_postgres_e2e.py::test_relay_load_four_to_ten_members`
runs it for 4 and 10 members against a live Docker Postgres and asserts zero loss.
Run the script on your deployment host and paste the JSON here:

> **Not measured yet on this machine** — the authoring machine had no Docker and
> no Postgres, so the relay load test was skipped there (`3 skipped`). Do not
> read a number into this section until someone records one from a real relay.
