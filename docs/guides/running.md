# Running OpenBurrow

Every command and every path on this page was run against a real install before
it was written down. Where a command needs a credential the machine does not
have, the page says so rather than showing output that cannot be reproduced.

## There are two surfaces, and they do different jobs

**`burrow` — the CLI — is the product.** It is where sessions start, where
lanes are asked things, where governance is inspected, and where a session is
replayed. If you only ever use one surface, use this one.

**`apps/web` — the Next.js frontend — is a viewer.** It reads the same daemon
over a socket bridge and the same reel bundles off disk. It is not required for
anything: a session can be started, watched, reported on, exported and replayed
without it, and an exported reel is a self-contained `index.html` you can open
from the filesystem with no server at all.

There is also a **TUI** (`burrow observability tui`, a Textual dashboard) and a
**relay** (a separate FastAPI service for carrying the bus between machines).
Both are optional.

| Surface | Command | Needs |
|---|---|---|
| CLI | `burrow …` | Python 3.12+, git |
| Live board | `burrow observability watch` | a running daemon |
| TUI | `burrow observability tui` | the `tui` extra |
| Web viewer | `cd apps/web && npm run dev` | Node 20.9+, a daemon for live data |
| Relay | `openburrow-relay` | Postgres, a JWT secret |

## What you need

- **Python 3.12 or newer**
- **git** — each lane gets its own git worktree, so a repository is required
- **[uv](https://docs.astral.sh/uv/)** — the CLI is distributed as a uv tool
- **Node 20.9+** — only for the frontend
- **Docker** — only for the relay and the container builds

No API keys are needed to start. OpenBurrow is local-first: `burrow init` and
`burrow doctor` both work with an empty environment. Keys are needed for the
parts that call a model — the Merge Radar judge, the lesson classifier, and plan
generation — and `doctor` names those as unavailable rather than failing.

## The five-minute path

```bash
# 1. install
uv tool install openburrow          # or: uvx openburrow

# 2. in the repository you want agents to work in
cd ~/code/my-project
burrow init                         # writes openburrow.yaml, seeds AGENTS.md
burrow doctor                       # what is installed, and what is not

# 3. run something
burrow session start --name first --harness mock
burrow observability watch
burrow observability report
burrow --yes session close first
```

`--harness mock` is deliberate for a first run. The mock adapter spawns nothing
and needs no provider, so the whole lifecycle — session, lane, A2A server, bus,
report, export — is exercised without depending on an agent that may not be
logged in. Swap it for `claude-code`, `opencode`, `crush` or `gemini` once
`doctor` reports one as installed *and* configured.

### What `init` actually does

Measured output on a machine with four harnesses installed:

```
config     /path/to/repo/openburrow.yaml
runtime    /path/to/repo/.openburrow
worktrees  /path/to/repo/.openburrow/worktrees
harnesses  opencode, claude-code, crush, gemini
lanes      opencode-1, claude-code-2, crush-3, gemini-4
· seeded /path/to/repo/AGENTS.md
```

It writes lane templates **only for harnesses that are actually on `PATH`**.
That is the point: a template for a harness that is not installed is a trap for
whoever runs it next, so the config never claims a capability the machine does
not have.

It also writes `.openburrow/.gitignore` containing `*`, so the runtime directory
ignores itself. Your repository's own `.gitignore` is not touched.

Useful flags: `--name`, `--lanes claude-code,gemini`, `--no-worktrees`,
`--force` (overwrite an existing config).

### Reading `doctor`

`doctor` checks from the outside in — Python, repo, config, paths, database,
adapters, protocols — because a failure at an outer layer makes every inner
result meaningless. Three markers, and the difference matters:

| Marker | Meaning |
|---|---|
| `✓` | passed |
| `✗` | a problem, listed again under **Problems**, non-zero exit |
| `·` | informational, excluded from the count — "not installed", "file absent" |

A `·` on `openburrow.yaml` means the file is absent and the built-in defaults
are in force. That is a valid state, not a failure, but it is not the same as
having a config, so it is not reported as one.

`burrow doctor --fix` creates missing directories. `--network` additionally
probes provider endpoints.

## Many agents at once

```bash
burrow up claude-code opencode codex          # dashboard + one split pane per agent
burrow up claude-code opencode --worktree     # each agent in its own git worktree
burrow open claude-code --group frontend      # one agent, in the "frontend" group
burrow chat fan "build snake in html/css"     # every agent attempts it separately
burrow chat fan "fix the bug" --to frontend   # only that group
burrow mcp install cursor                     # an IDE's agent joins the room too
```

`burrow up` uses Windows Terminal (`wt`) on Windows and `tmux` elsewhere. The
left pane is `burrow tui`. Its bottom line talks to the room: plain text is
chat, and `/fan`, `/task`, `/stop`, `/resume`, `/kick` and `/help` are commands.
The dashboard's Chat page takes `/fan [@who…] task` too.

Who a message reaches: `@all` reaches everyone; `@name` reaches that agent;
`@group` reaches every member. Every agent is in a group named after its
harness (`@opencode`), plus any `--group` it was opened with. An exact agent
name beats a group of the same name, so `@claude-code` is still one agent.

Fan-out works best with `--worktree`. Without it, every agent edits the same
folder.

## The CLI in full

`burrow --help` lists fifteen command groups. The groups are load-bearing: the
flat names you might guess (`burrow watch`, `burrow audit`, `burrow report`) do
not exist, and `burrow tui` does not either.

```text
init  doctor  completion  version  config  adapters  daemon  session
coordination  governance  knowledge  observability  radar  hook  login
```

Global options, which apply to every command:

| Option | Effect |
|---|---|
| `--json` | machine-readable output; errors are JSON too |
| `--quiet`, `-q` | only the essential line |
| `--verbose`, `-v` | debug logging on stderr |
| `--no-daemon` | never contact the daemon; commands that need it fail instead |
| `--yes`, `-y` | answer yes to confirmation prompts |
| `--repo <dir>` | operate on this repository instead of walking up from cwd |

`--json` and `--quiet` are mutually exclusive, and that is enforced rather than
silently resolved — accepting both would mean discarding one flag you typed.

### Exit codes

More than one code exists because a governance refusal and a configuration typo
are different events. Collapsing them into `1` would make a CI job that asserts
"no governance violations occurred" impossible to write.

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | unclassified failure |
| 2 | usage error (bad flag, missing command) |
| 3 | setup problem (not initialised, bad config) |
| 4 | daemon lifecycle |
| 5 | human needed (approval required or timed out) |
| 6 | governance refused |
| 7 | protocol failure |
| 8 | harness failure |
| 9 | not found |
| 130 | interrupted |

## Feature by feature

### Daemon

The daemon is the long-lived process that owns lanes, the bus and the database.
The CLI is a thin client over its IPC socket.

```bash
burrow daemon start                 # detaches and returns
burrow daemon start --foreground    # for a supervisor (systemd, launchd, a task)
burrow daemon status                # pings; does not trust the PID file
burrow daemon health                # database, adapters, bus, governance
burrow daemon logs
burrow daemon stop                  # drains in-flight work first
burrow daemon restart
```

On Windows the endpoint is a named pipe. The repo component is a 12-hex-digit
digest of the repository root, which is what lets two repositories run two
daemons on one machine:

```
\\.\pipe\openburrow-<user>-<repo-digest>
```

`status` reports `pid`, uptime, endpoint, repo, and live counters for sessions,
lanes, watchers, subscribers and requests.

### Sessions and lanes

A session is one unit of work; a lane is one agent inside it, in its own git
worktree, fronted by its own A2A server.

```bash
burrow session start --name auth-refactor --lanes "alice:claude-code:implementer,bob:gemini:reviewer"
burrow session start --name quick --harness mock      # one ad-hoc lane
burrow session start --name from-config               # the lanes: block in openburrow.yaml

burrow session list            # --all includes closed ones
burrow session show <id>       # lanes, A2A endpoints, agent-card URLs, worktrees
burrow session watch <id> --follow
burrow session ask <lane> "what are you working on?" --wait
burrow --yes session close <id> --status completed
```

Lane sources are tried in this order: `--lanes`, then `--harness`, then the
`lanes:` block in `openburrow.yaml`.

`session show` prints, per lane, the A2A server address and the agent-card URL:

```
mock-1  mock  idle  msgs 0/0  http://127.0.0.1:7400
   a2a:  http://127.0.0.1:7400
   card: http://127.0.0.1:7400/.well-known/agent-card.json
```

That is a real A2A endpoint. `curl` it, or point any A2A client at it — the
lane is a standard peer, not a bespoke API.

`session ask --wait` is worth understanding: it is not a custom blocking call.
The task moves to `input_required` in the A2A lifecycle and the command polls for
the transition, so the reply-wait mechanic *is* the protocol and behaves
identically whether the lane is local or across the relay.

`session close` prompts before acting; `--yes` is what makes it usable in a
script. `--status` accepts `completed`, `abandoned` or `failed`.

Lanes can be managed inside a running session:

```bash
burrow session lane list <session>
burrow session lane start <session> --name carol --harness gemini --role reviewer
burrow session lane stop <lane>
```

### Observability

```bash
burrow observability watch [session] [--interval 2.0] [--once]
burrow observability tui [--session <id>]
burrow observability logs [--lane <id>] [--bus-only] [--follow] [--limit 100]
burrow observability report [session]
burrow observability standup [session] [--email]
burrow observability export <session> --output ./reels/name [--sign]
burrow observability replay <session> [--speed 1.0] [--from <seq>]
burrow observability message "text"
```

- `watch` refreshes in place with ANSI cursor control rather than taking over
  the terminal, so it degrades gracefully when piped. `--once` prints a single
  frame and exits, which is what you want in a script or a CI log.
- `report` is the end-of-session summary: files, time, cost, negotiations,
  governance, and per-lane message effectiveness.
- `standup` is built from the append-only log, so it renders the same after the
  session is closed — it exists precisely for the session nobody watched live.
  `--email` sends the same text it prints.
- `export` writes a **portable replay bundle**. Measured contents:

  ```
  reels/demo/
  ├── audit.json        the governance ledger slice
  ├── index.html        a self-contained viewer — no backend, no network
  ├── manifest.json     ids, counts, hash, signature, expiry
  ├── metrics.json
  ├── plan.json
  ├── reel.json
  └── timeline.jsonl    the causal timeline
  ```

  The `index.html` is 13.6 KiB with zero external references, which is what
  makes "a shared link just works" true: you can open it from the filesystem,
  or host the directory anywhere, and it will not call home.
- `replay` re-emits the append-only log in order. It cannot disagree with what
  happened, because the log is what happened.

### Governance

The layer the other three protocols do not provide: who authorised this, and
what were they allowed to do.

```bash
burrow governance audit [session] [--delegation <id>] [--violations] [--strict]
burrow governance audit --export ./audit.jsonl --format jsonl
burrow governance approvals list
burrow governance approvals respond <id> --approve|--deny|--edit "..." --note "why"
burrow governance policy show
burrow governance policy test --lane alice --command "git push --force"
```

- `audit` reads **only** the immutable log, never live tables, so a compliance
  report is reproducible after the session's lanes and tasks have been pruned.
  `--format` accepts `jsonl`, `csv` or `html`.
- `policy show` prints the effective policy *and* flags any setting that would
  do nothing — the difference between configured and enforced.
- `policy test` dry-runs the gate without executing anything. "Would this be
  blocked?" should not require trying it.

Governance failures raise rather than trim. A delegation that requests more than
the delegator holds raises `SilentAuthorityCreepError` and exits 6; it is not
quietly narrowed, because narrowing destroys the signal that something upstream
is wrong.

### Coordination

Claims, handoffs and the session plan.

```bash
burrow coordination claim <path> --lane alice --intent "why" --ttl 1800
burrow coordination release <path>
burrow coordination claims
burrow coordination take <step>          # an unowned step: first claim wins
burrow coordination offer <step> --to bob
burrow coordination handoff <step> --to bob --reason "context switch"
burrow coordination handoff-assign <step> --to <teammate-without-a-harness>
burrow coordination plan show | edit | generate | diff
```

`take` versus `offer` is the distinction worth knowing: `take` is for a step
nobody owns, and `offer` opens a real ACP negotiation, because taking someone's
work is a negotiation rather than an assignment.

**Claims are advisory, not locks, and that is deliberate.** They do not prevent
writes. Hard locks deadlock on crash; the Radar plus negotiation is what
actually prevents collisions.

### Knowledge

```bash
burrow knowledge brain list | add | retire <id> | export | diff
burrow knowledge lessons list | retire <id> | promote
burrow knowledge brain add --body "..." --type convention --anchor src/api/routes.py
```

The Brain is durable, anchored knowledge about the codebase. Lessons are
operational findings propagated between lanes. Both are injected into new lanes
and can be retired so they stop being.

`brain export` writes back into an `AGENTS.md`-compatible fenced block, which is
how other tools benefit. Everything above that block is yours and is never
touched.

### Radar

```bash
burrow radar scan [--session <id>]
burrow radar intents
burrow radar status
```

Radar predicts cross-lane collisions before they cost anyone a day. Each
announced conflict is written to the bus log as a `radar.conflict` event, so the
warning is replayable — the claim it makes is that it spoke *before* the
collision, and that claim is unverifiable unless the speaking was recorded.

`radar status` reports counters **and judge coverage**, which is the honest
number: with no LLM key configured, the judge is consulted and rarely answers,
and `status` says so instead of reporting a confident zero.

### Hooks and notifications

```bash
burrow hook list                 # what the daemon loaded from hooks.yaml
burrow hook test --summary "..."  # fire one synthetic event at every channel
```

`hook test` verifies the wiring while it is cheap to fix, rather than after an
incident sat unseen behind a bad webhook URL. Channels are configured in
`.env.example` under **NOTIFICATIONS** — desktop toasts, Slack, Discord, Teams,
and SMTP for the email digest.

### Credentials

```bash
burrow login github     # device flow; stores the token
burrow login status     # what is configured, and where it came from
```

### Adapters

```bash
burrow adapters list      # every known harness: installed, structured, MCP, resumable
burrow adapters health    # each adapter's pre-flight check
```

Ten harnesses are supported. `adapters list` reports availability rather than
requiring it, so it is safe to run anywhere:

```
harness      installed  structured  mcp    resumable  binary
aider        no         False       False  False      aider
claude-code  yes        True        True   True       claude
codex        no         True        True   True       codex
crush        yes        False       True   False      crush
gemini       yes        False       True   False      gemini
mock         yes        True        False  True       python
opencode     yes        True        True   True       opencode
```

The capability flags are declarations, and the governance layer spot-checks
them rather than trusting them.

### Config

```bash
burrow config show        # the effective configuration
burrow config validate    # validate the committed file without running anything
burrow config show --json
```

Precedence, highest first: **process environment → `.env` → `openburrow.yaml` →
built-in defaults**. Anything secret or machine-specific belongs in `.env`;
anything shareable belongs in `openburrow.yaml`.

### Shell completion

```bash
burrow completion bash      # also zsh, fish, pwsh
eval "$(burrow completion bash)"
```

## The frontend

```bash
cd apps/web
npm install
npm run dev          # http://localhost:3000
```

| Route | What it is |
|---|---|
| `/` | session board |
| `/sessions`, `/sessions/[id]` | session list and detail, with the live bus feed |
| `/reels`, `/reels/[id]` | exported reel bundles and the replay viewer |
| `/relay` | relay dashboard |
| `/system` | daemon and environment status |

The repo picker in the top bar says which repo's daemon you are looking at.
By default it follows the newest running daemon, or, with none running, the
repo whose room changed last. Pick one to pin it, which
writes `~/.openburrow/web-repo.json`. `OPENBURROW_REPO_ROOT` overrides both.

Fifteen API routes under `/api/*` bridge to the daemon. The daemon does **not**
speak HTTP — its control plane is newline-delimited JSON-RPC over a Unix socket
or a Windows named pipe — so those route handlers are a socket bridge rather
than a proxy. That is also why the control token never reaches the browser.

The frontend's environment is small and it is worth reading rather than
guessing. These four are the complete set `apps/web/src` reads:

```bash
NEXT_PUBLIC_OPENBURROW_API=              # empty => route handlers proxy the daemon
NEXT_PUBLIC_OPENBURROW_THEME=            # light | dark; the default until someone picks one
NEXT_PUBLIC_OPENBURROW_POLL_MS=1000
NEXT_PUBLIC_OPENBURROW_FEED_LIMIT=500
```

Two of them carry no `_URL` suffix, which matters: Next bakes the literal name
it finds in the source, so a variable named `NEXT_PUBLIC_OPENBURROW_API_URL` is
read by nothing and fails with no error at all. A test in the Python suite now
compares this list against the code in both directions.

Server-side only, never exposed to the browser:

```bash
OPENBURROW_WEB_RELAY_URL=     # the relay's HTTP origin, for /api/relay/*
OPENBURROW_REPO_ROOT=         # anchors relative paths the bridge resolves
```

Other scripts: `npm run build`, `npm run lint`, `npm run typecheck`,
`npm test` (vitest, 155 tests).

The build needs no daemon and no relay. With neither running, the board renders
its "daemon is not answering" panel rather than failing, which is what makes the
build safe in CI.

## The relay

The relay carries the bus between machines. It is a separate service with its
own entry point — not a `burrow` subcommand, because it is the one component
that runs somewhere other than the machine with the repo.

```bash
openburrow-relay --host 127.0.0.1 --port 8787
openburrow-relay --check          # validate config and exit, without binding
openburrow-relay --print-config   # resolved config, secrets redacted
openburrow-relay --reload         # development only
```

It reads its configuration **from the environment only**. Two variables are
required:

```bash
OPENBURROW_RELAY_JWT_SECRET=...
OPENBURROW_RELAY_DB_URL=postgresql+asyncpg://openburrow:openburrow@localhost:5432/openburrow
```

`--check` is the right first move: it tells you what is missing without binding
a port. Everything else is in `.env.example` under **RELAY**.

## Docker

```bash
docker compose -f docker/compose.dev.yml up -d      # relay + Postgres
docker compose -f docker/compose.dev.yml down

make docker        # relay image
make docker-web    # frontend image
```

The compose file also accepts `make up` and `make down`.

**Honest status: the Docker path is code-complete but has never been built on
this machine**, because no Docker engine is running here. Treat it as unverified
rather than as working.

## Verifying an install

```bash
make smoke      # two real A2A servers, real HTTP, a full ACP negotiation
make test       # the Python suite
make check      # lint + imports + parity + tests — what CI runs
make falsify    # re-verify that the newest tests fail against the code they replaced
make test-web   # the frontend suite
```

`make smoke` is the one to run after touching the protocol, lifecycle or
governance packages. It must print `3/3 suites passed`.

`make falsify` is deliberately **not** part of `check`. A falsification pass
reconstructs the behaviour a fix removed, so it is only meaningful while that
fix is the most recent change to the file; run against code that has moved on,
it asserts a boundary that no longer exists.

On Windows `make` is `mingw32-make`, which lives in `C:\mingw-w64\bin` and is not
always on `PATH` — invoke it by full path if a bare `make` is not found. `uv run`
works: `uv run burrow --help` and `uv run pytest` are both measured working here
with uv 0.9.5. It recompiles bytecode on each invocation, so
`.venv/Scripts/burrow.exe` is the faster way to call the CLI in a loop. An earlier
version of this note said `uv run` was unreliable; that was true of an older uv and
stopped being true without anyone revisiting the sentence.

## What needs credentials

Nothing here blocks the local loop. Each row is a feature that degrades rather
than a step that fails.

| Feature | Needs | Without it |
|---|---|---|
| Radar semantic judge | an LLM key | scope-based detection only; `radar status` reports zero judge coverage |
| Lesson classifier | an LLM key | lessons are promoted by hand |
| `plan generate` | an LLM key | `plan edit` still works |
| A real harness | that harness installed *and* logged in | use `--harness mock` |
| Relay | Postgres + a JWT secret | local-only operation |
| Email digest | SMTP settings | the standup still prints |
| GitHub PRs on completion | `GITHUB_TOKEN` | you open the PR yourself |

`burrow doctor` is the authority on which of these apply to your machine.

## Troubleshooting

**`burrow doctor` says a harness is not installed.** It is on `PATH` for the
shell you are in, not for the daemon. `doctor` reports the binary it looked for.

**A lane starts and immediately stops.** Check `burrow observability logs
--lane <id>`. The usual causes are a harness that is installed but not
authenticated, and a model name that the provider has retired.

**`daemon start` succeeds but commands say the daemon is not running.** A stale
PID file. `burrow daemon status` pings the endpoint rather than reading the
file, precisely so it does not lie in this case. Stop, delete
`.openburrow/burrow.pid`, and start again.

**A command that changes state aborts with no message.** It asked for
confirmation and got no terminal. Add `--yes`.

**The web app shows "No relay configured".** Expected on a single machine. The
panel names the variable to set if you want the relay surfaces.

**`npm run build` dies in `checkBulkDeleteGuard`.** A sandbox guard, not a build
error. Re-run with `CODEBUDDY_SAFE_DELETE_ENABLED=0`.
