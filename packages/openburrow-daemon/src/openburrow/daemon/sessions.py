"""Session and lane orchestration.

:class:`SessionManager` is where a session stops being a data structure and
becomes running processes. It owns the lifecycle:

1. Create the session row and the git branch.
2. For each lane: create a worktree, spawn the harness, start its A2A server,
   register it on the bus, begin watching its worktree.
3. Keep them alive: heartbeats, crash detection, restart policy.
4. Tear them down: stop harnesses, close A2A servers, clean worktrees.

Everything that touches an external process lives here, and nothing above this
module spawns anything. That containment is what makes ``burrow daemon restart``
safe: there is exactly one place that can leak a process.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import shutil
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from openburrow.a2a.lifecycle import TaskLifecycleManager
from openburrow.a2a.server import LaneA2AServer
from openburrow.adapters import AdapterRegistry, HarnessAdapter, HarnessOutput, SpawnSpec
from openburrow.core.config.load import ResolvedConfig
from openburrow.core.db.engine import Database
from openburrow.core.db.repository import AuditLog, BusEventLog, Repository
from openburrow.core.errors import (
    AdapterError,
    ConfigError,
    LaneNotFoundError,
    PolicyViolation,
    SessionNotFoundError,
)
from openburrow.core.logging import bind_context, get_logger
from openburrow.core.models import (
    A2ATask,
    ApprovalRequest,
    AuditRecord,
    AuditSeverity,
    BusMessage,
    Lane,
    LaneRole,
    LaneStatus,
    MessagePriority,
    Performative,
    Plan,
    PlanStep,
    Session,
    SessionStatus,
    StepStatus,
    TaskState,
    TrustBoundary,
    Urgency,
    now,
)
from openburrow.core.paths import repo_id_for
from openburrow.daemon import sandbox
from openburrow.daemon.bus import EventBus
from openburrow.daemon.chaos import ChaosEngine
from openburrow.daemon.context import LaneBriefing, assemble_lane_briefing
from openburrow.daemon.filewatch import FileChange, WatcherPool
from openburrow.daemon.observability import (
    record_lane_output,
    record_lesson_hit,
    record_lesson_injection,
    record_retry,
    record_usage,
    span,
)
from openburrow.daemon.recovery import RecoveryManager
from openburrow.daemon.worktrees import create_worktree, remove_worktree
from openburrow.governance import (
    DelegationLedger,
    PolicyGate,
    detect_capability_mismatch,
    detect_cross_boundary_message,
    detect_injection,
    scan_for_secrets,
    scrub_secrets,
)

log = get_logger(__name__)

#: How often to check lane heartbeats and restart crashed harnesses.
HEARTBEAT_INTERVAL_S = 5.0


def _port_is_free(host: str, port: int) -> bool:
    """Whether ``host:port`` can be bound right now. Racy, but only a hint:
    the server's own bind is what fails loudly if someone wins the race."""
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            probe.bind((host, port))
        except OSError:
            return False
    return True


@dataclass(slots=True)
class RunningLane:
    """A lane plus everything keeping it alive."""

    lane: Lane
    adapter: HarnessAdapter
    server: LaneA2AServer | None = None
    reader_task: asyncio.Task[None] | None = None
    #: Last crash's stderr reason, to stop restarting a deterministic failure.
    last_crash_reason: str = ""
    #: Set once restarts are given up. Not inferred from lane.status: the
    #: adapter's own stop() also writes STOPPED, e.g. after a chaos kill that
    #: *should* be restarted.
    retired: bool = False

    @property
    def lane_id(self) -> str:
        return self.lane.id


def _room_briefing_message(
    lane: Lane, session: Session, room_text: str, peers: list[Lane]
) -> BusMessage:
    """Wrap the room context (peers and house rules) as a bus message.

    Kept apart from the knowledge briefing because the two answer different
    questions and fail independently: a lane with nothing recorded in the Brain
    still needs to know it is in a room with peers, and the knowledge briefing's
    ``lane.briefed`` event must keep reporting "nothing recorded" honestly when
    that is all that happened.
    """
    from openburrow.adapters.room import lane_identity

    return BusMessage(
        session_id=lane.session_id,
        thread_id=session.thread_id,
        recipients=[lane.id],
        subject="Room briefing",
        body=room_text,
        payload={
            "openburrow:room_briefing": {
                "identity": lane_identity(lane),
                "peers": [lane_identity(peer) for peer in peers],
            }
        },
    )


def _briefing_message(lane: Lane, session: Session, briefing: LaneBriefing) -> BusMessage:
    """Wrap a briefing as a bus message.

    A message rather than a bespoke delivery call, because ``inject_message`` is
    the one path that already knows how each harness accepts input — and because
    it puts the briefing on the bus, where a reel can show what a lane was told.

    The sender is left empty on purpose. This is not from a lane and not from the
    operator, and the rendered attribution reads "from another agent", which is
    what the briefing text itself already says about where the knowledge came
    from. Naming a lane here would be a lie a reader could not detect.
    """
    return BusMessage(
        session_id=lane.session_id,
        thread_id=session.thread_id,
        recipients=[lane.id],
        subject="Project briefing",
        body=briefing.text,
        payload={"openburrow:briefing": briefing.as_dict()},
    )


class _ScopedRepository:
    """Repository proxy that commits each call in its own session.

    The lifecycle manager and ledger outlive any request, so handing them a
    single SQLAlchemy session leaves an open write transaction after the first
    mutation and every other writer hits "database is locked". Each call here
    opens and commits its own short transaction instead.
    """

    def __init__(self, database: Database) -> None:
        self._database = database

    async def _one(self) -> Any:
        return self

    async def save(self, model: Any) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).save(model)

    async def get(self, model_cls: Any, entity_id: str) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).get(model_cls, entity_id)

    async def list_by(self, model_cls: Any, **filters: Any) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).list_by(model_cls, **filters)

    async def count(self, model_cls: Any, **filters: Any) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).count(model_cls, **filters)

    async def open_tasks(self, session_id: str) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).open_tasks(session_id)

    async def delegation_chain(self, delegation_id: str) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).delegation_chain(delegation_id)

    async def plan_for_session(self, session_id: str) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).plan_for_session(session_id)

    async def steps_for_plan(self, plan_id: str) -> Any:
        async with self._database.session() as db_session:
            return await Repository(db_session).steps_for_plan(plan_id)


class _ScopedAudit:
    """AuditLog proxy that commits each record in its own short transaction."""

    def __init__(self, database: Database) -> None:
        self._database = database

    async def record(self, record: Any) -> Any:
        async with self._database.session() as db_session:
            return await AuditLog(db_session).record(record)


class SessionManager:
    """Owns running sessions and their lanes."""

    def __init__(
        self,
        config: ResolvedConfig,
        database: Database,
        bus: EventBus,
        registry: AdapterRegistry,
        *,
        human_id: str = "",
        human_email: str = "",
    ) -> None:
        self.config = config
        self.database = database
        self.bus = bus
        self.registry = registry
        self.human_id = human_id or config.settings.governance_human_id
        self.human_email = human_email or config.settings.governance_human_email

        self._running: dict[str, RunningLane] = {}  # lane_id -> RunningLane
        #: Ports handed to adapters that run their own server (OpenCode). Kept
        #: separate from the A2A ports so a lane's harness server and its A2A
        #: endpoint can never land on the same number.
        self._lane_ports: set[int] = set()
        self._sessions: dict[str, Session] = {}  # session_id -> Session
        self._watchers = WatcherPool()
        # Item 49: per-lane inbound message timestamps for the A2A rate limit.
        self._inbound_times: dict[str, deque[float]] = {}
        # Item 148: one live reel recorder per session.
        self._recorders: dict[str, Any] = {}
        self._reel_sub: Any = None
        self._reel_task: asyncio.Task[None] | None = None
        self._supervisor: asyncio.Task[None] | None = None
        #: Kept so fire-and-forget callbacks are not collected mid-flight.
        self._task_refs: set[asyncio.Task[object]] = set()
        self._lifecycle: TaskLifecycleManager | None = None
        self._ledger: DelegationLedger | None = None
        self._gate: PolicyGate | None = None
        # Built in start(), alongside the lifecycle manager: recovery needs the
        # same wiring (db, bus, this manager) and is consulted by the supervisor
        # from the first heartbeat.
        self.recovery: RecoveryManager | None = None
        #: The chaos engine is handed in by the daemon after construction (it
        #: exists only when chaos_enabled); None means faults are never injected.
        self._chaos_engine: ChaosEngine | None = None
        #: Item 66: daemon resource caps can pause new lane admissions.
        self.admission_paused = False
        self.admission_pause_reason = ""

    # --- wiring ------------------------------------------------------------
    @property
    def lifecycle(self) -> TaskLifecycleManager:
        if self._lifecycle is None:
            raise RuntimeError("SessionManager.start() must run before use")
        return self._lifecycle

    @property
    def ledger(self) -> DelegationLedger:
        if self._ledger is None:
            raise RuntimeError("SessionManager.start() must run before use")
        return self._ledger

    async def start(self) -> None:
        """Attach the lifecycle manager to the bus and begin supervising."""
        repo = _ScopedRepository(self.database)
        audit = _ScopedAudit(self.database)

        def log_writer() -> BusEventLog:
            # Each emit needs a fresh session; the bus resolves one lazily.
            # A plain function, not `async def`: the manager calls this and
            # then awaits the *log*. An async factory would hand back a
            # coroutine that nothing awaits, which is one of the ways this
            # path was broken before — the other call site passed a sync
            # factory into the same broken `async with`.
            return BusEventLog(self.database.session_factory())

        self._lifecycle = TaskLifecycleManager(repo, log_writer, self.config.settings)  # type: ignore[arg-type]
        # Item 122: plan progress follows real A2A task lifecycle states.
        self._lifecycle.on_change(self._on_task_change)
        self.recovery = RecoveryManager(self.config, self.database, self.bus, self)
        self._ledger = DelegationLedger(
            repo,  # type: ignore[arg-type]
            audit,  # type: ignore[arg-type]
            self.config.settings,
            human_id=self.human_id,
            human_email=self.human_email,
            max_depth=self.config.governance.max_delegation_depth,
            allow_redelegation=self.config.governance.allow_redelegation,
            authority_inheritance=self.config.governance.authority_inheritance,
        )

        self._supervisor = asyncio.create_task(self._supervise())
        self._reel_sub = self.bus.subscribe(event_types=None)
        self._reel_task = asyncio.create_task(self._reel_loop())
        log.info("sessions.manager_started")

    async def stop(self) -> None:
        if self._supervisor is not None:
            self._supervisor.cancel()
            # Awaiting a task we just cancelled raises the cancellation we caused,
            # so suppressing it is the point rather than an oversight.
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._supervisor
            self._supervisor = None
        await self._watchers.stop_all()
        if self._reel_task is not None:
            self._reel_task.cancel()
            self._reel_task = None
        for lane_id in list(self._running):
            await self.stop_lane(lane_id, reason="daemon shutdown")
        log.info("sessions.manager_stopped")

    # --- session lifecycle -------------------------------------------------
    async def create_session(
        self,
        *,
        name: str,
        description: str = "",
        branch: str = "",
        base_branch: str = "",
        owner: str = "",
        tags: list[str] | None = None,
        extra_branches: list[str] | None = None,
        lanes: list[dict] | None = None,
    ) -> Session:
        """Create a session and bring up its lanes.

        Lanes come either from the caller's explicit list or from the repo's
        ``openburrow.yaml`` templates. Explicit wins, so a one-off session does
        not require editing committed configuration.
        """
        owner = owner or self.human_id or "local"
        repo_root = self.config.paths.repo_root
        branch = branch or f"{self.config.repo.project.branch_prefix}{name}"

        session = Session(
            name=name,
            description=description,
            owner=owner,
            repo_root=str(repo_root),
            branch=branch,
            base_branch=base_branch or self.config.repo.project.default_branch,
            status=SessionStatus.CREATED,
            tags=tags or [],
            extra_branches=[str(b).strip() for b in (extra_branches or []) if str(b).strip()],
            started_at=now(),
        )
        session.thread_id = session.id

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            await repo.save(session)

        self._sessions[session.id] = session
        if bool(getattr(self.config.settings, "reel_enabled", True)):
            from openburrow.reel import ReelRecorder

            self._recorders[session.id] = ReelRecorder(
                session_id=session.id,
                session_name=session.name,
                directory=self.config.paths.casts_dir,
                enabled=True,
            )
        await self.bus.emit(
            event_type="session.created",
            session_id=session.id,
            thread_id=session.thread_id,
            summary=f"session '{name}' created on branch {branch}",
            payload=session.model_dump(mode="json"),
        )

        # Multi-branch sessions (item 82): create each extra branch as a real
        # worktree beside the lane worktrees so the session can span >1 branch.
        for extra in session.extra_branches:
            folder = "_".join(extra.replace("/", "_").split())[:60] or "extra"
            extra_path = self.config.paths.worktree_root / f"branch-{folder}"
            branch_result = await create_worktree(
                self.config.settings.git_bin,
                repo_root,
                extra_path,
                branch=extra,
                base=session.base_branch,
            )
            if not branch_result.ok:
                log.warning(
                    "session.extra_branch_failed", branch=extra, detail=branch_result.detail
                )

        lane_specs = lanes if lanes is not None else self._lanes_from_config()
        for spec in lane_specs:
            try:
                await self.start_lane(session, **spec)
            except Exception as exc:
                log.error("session.lane_failed", session_id=session.id, spec=spec, error=str(exc))
                await self.bus.emit(
                    event_type="lane.failed",
                    session_id=session.id,
                    summary=f"lane '{spec.get('name')}' failed to start: {exc}",
                )

        session.status = SessionStatus.ACTIVE if session.lanes else SessionStatus.CREATED
        await self._persist_session(session)
        log.info(
            "session.created",
            session_id=session.id,
            name=name,
            lanes=len(session.lanes),
        )
        return session

    def _lanes_from_config(self) -> list[dict]:
        """Turn ``openburrow.yaml`` lane templates into start specs."""
        specs: list[dict] = []
        for template in self.config.repo.lanes:
            specs.append(
                {
                    "name": template.name,
                    "harness": template.harness,
                    "role": template.role,
                    "owner": self.human_id or template.name,
                    "claims": list(template.claims),
                    "model": template.model,
                    "env_passthrough": list(template.env_passthrough),
                    "max_runtime_s": template.max_runtime_s,
                    "idle_timeout_s": template.idle_timeout_s,
                    "can_delegate": template.can_delegate,
                    "transferable": template.transferable,
                    "extra_args": list(template.extra_args),
                }
            )
            # Optional keys only when set, so a spec never carries empty
            # defaults that would shadow the adapter's own behaviour.
            if template.command:
                specs[-1]["command"] = template.command
            if template.use_pty:
                specs[-1]["use_pty"] = True
            if template.env:
                specs[-1]["env"] = dict(template.env)
        return specs

    async def start_lane(  # noqa: PLR0912 - one linear setup path; splitting hides its order
        self,
        session: Session,
        *,
        name: str,
        harness: str,
        role: str = "peer",
        owner: str = "",
        claims: list[str] | None = None,
        model: str = "",
        env_passthrough: list[str] | None = None,
        max_runtime_s: int = 0,
        idle_timeout_s: int = 900,
        can_delegate: bool = True,
        transferable: bool = True,
        extra_args: list[str] | None = None,
        command: list[str] | str = "",
        use_pty: bool = False,
        env: dict[str, str] | None = None,
        worktree: Path | None = None,
        attached: bool = False,
        in_place: bool = False,
        groups: list[str] | None = None,
    ) -> Lane:
        """Create a worktree, spawn the harness, and expose it as an A2A peer.

        ``attached``: the user's own terminal pane runs the harness (``burrow``)
        and the daemon only gates its spec, routes messages, and queues them for
        the pane to type in. Same worktree, governance and room either way.

        ``in_place``: work in the repo itself, no worktree, the way a person runs
        ``claude`` in their project. Agents sharing a folder see each other's
        files at once; claims stay advisory (AGENTS.md), so nothing locks.
        Session cleanup only removes paths under the worktree root, so the repo
        is never deleted.
        """
        if self.admission_paused:
            raise ConfigError(
                "daemon is under resource pressure — new lanes are paused",
                hint=(
                    f"{self.admission_pause_reason}. Wait for load to drop or raise "
                    "OPENBURROW_DAEMON_MAX_CPU_PCT / OPENBURROW_DAEMON_MAX_MEM_MB."
                ),
                context={"reason": self.admission_pause_reason},
            )
        owner = owner or session.owner
        lane = Lane(
            session_id=session.id,
            name=name,
            harness=harness,
            role=LaneRole(role) if role in {r.value for r in LaneRole} else LaneRole.PEER,
            owner=owner,
            status=LaneStatus.STARTING,
            base_commit=session.base_commit,
            env_passthrough=env_passthrough or [],
            max_runtime_s=max_runtime_s,
            idle_timeout_s=idle_timeout_s,
            can_delegate=can_delegate,
            transferable=transferable,
            trust_boundary=str(TrustBoundary.INTRA_REPO),
        )
        lane.metadata["claims"] = claims or []
        lane.metadata["extra_args"] = extra_args or []
        # Lets a lane's chat tool find this daemon from inside its worktree, where
        # walking up for a repo marker stops at the worktree's own `.git` file.
        lane.metadata["repo_root"] = str(self.config.paths.repo_root)
        lane.metadata["model"] = model
        if attached:
            lane.metadata["attached"] = True
        if groups:
            # `@frontend` reaches every lane in the group; see room.addressed().
            lane.metadata["groups"] = [g.strip().lower().lstrip("@") for g in groups if g.strip()]
        # The custom adapter reads its command, PTY preference and env from
        # these keys; every other adapter ignores them in favour of its own
        # binary. Carried on the lane rather than resolved here so the adapter
        # stays the single place that knows what its harness needs.
        if command:
            lane.metadata["command"] = command
        if use_pty:
            lane.metadata["use_pty"] = True
        if env:
            lane.metadata["env"] = dict(env)

        # --- worktree -----------------------------------------------------
        if in_place:
            worktree_path = self.config.paths.repo_root
            lane.worktree_path = str(worktree_path)
            lane.metadata["in_place"] = True
        else:
            worktree_path = worktree or self.config.paths.lane_worktree(lane.id)
            lane.worktree_path = str(worktree_path)
            lane.branch = f"{session.branch}/{name}"
            # Item 75: a real git worktree on the lane's own branch. Falls back to
            # a plain directory outside git with the failure logged, never claimed.
            wt_result = await create_worktree(
                self.config.settings.git_bin,
                self.config.paths.repo_root,
                worktree_path,
                branch=lane.branch,
                base=session.base_branch,
            )
            lane.metadata["worktree_is_git"] = wt_result.ok
            if not wt_result.ok:
                lane.metadata["worktree_note"] = wt_result.detail

        # --- adapter ------------------------------------------------------
        adapter = self.registry.create(harness, lane=lane)

        # --- private server port -------------------------------------------
        # A harness that runs its own localhost server (OpenCode) needs a port
        # nobody else holds. Allocated here, before the spec is built, so the
        # policy gate sees the same argv that runs, and reserved so a second
        # lane starting a moment later cannot be handed the same number.
        if int(getattr(adapter, "own_server_port_base", 0) or 0) > 0:
            lane.metadata["lane_port"] = self._allocate_lane_port(int(adapter.own_server_port_base))

        # --- policy gate --------------------------------------------------
        # Between building the plan and executing it, which is the only place a
        # pre-execution gate can be. The plan is built here rather than inside
        # ``start`` so that the thing gated and the thing spawned are the same
        # object: a gate that inspects a separately-built plan is inspecting a
        # different command than the one that runs.
        #
        # ``build_spawn_spec`` is pure in every adapter — no mkdir, no open, no
        # write — and that purity is what makes this possible. A builder with
        # side effects would have to be gated *after* the side effect, which is
        # to say after the thing the gate exists to prevent.
        spec = adapter.prepare_spawn_spec(lane)
        await self._gate_spawn(lane, spec, role=role)

        # --- sandbox ------------------------------------------------------
        # After the gate and before the spawn. After the gate so a denied
        # command is refused rather than wrapped and then refused — a sandbox
        # availability check on the path of a command that was never going to
        # run would turn a policy denial into a confusing "backend missing"
        # error. Before the spawn so the object that runs is the object that was
        # gated and then wrapped, in that order, with nothing rebuilt in between.
        #
        # ``wrap`` raises when sandboxing was asked for and cannot be provided.
        # That is the intended behaviour, not a rough edge: an operator who sets
        # sandbox_enabled=true and gets no sandbox has been told something
        # false, and will act on it.
        spec = sandbox.wrap(self.config.settings, spec, repo_root=self.config.paths.repo_root)

        with bind_context(session_id=session.id, lane_id=lane.id, harness=harness):
            try:
                # The span opens *after* the gate, so a refused spawn produces no
                # lane span at all. A span that exists for a lane which never
                # started reads, in a trace viewer, exactly like a lane that
                # started and did nothing — which is the opposite of the truth.
                with span("lane.start", **{"lane.name": name, "lane.harness": harness}):
                    if attached:
                        await adapter.attach(lane, spec)
                    else:
                        await adapter.start(lane, spec=spec)
            except AdapterError as exc:
                lane.status = LaneStatus.CRASHED
                await self._persist_lane(lane)
                raise ConfigError(
                    f"could not start harness {harness!r} for lane {name!r}",
                    hint=exc.hint or "Run `burrow doctor` to check the harness is installed.",
                    context={"harness": harness, "lane": name},
                    cause=exc,
                ) from exc

            # --- reel recording (item 148) -------------------------------
            recorder = self._recorders.get(session.id)
            if recorder is not None:
                recorder.open_lane(lane.id, title=lane.name)

            # --- A2A server ----------------------------------------------
            server: LaneA2AServer | None = None
            if self.config.bus.enabled:
                server = LaneA2AServer(
                    lane,
                    # ``effective_capabilities``, not ``capabilities``: an
                    # adapter that degraded during start — OpenCode falling back
                    # to PTY mode when its headless server will not come up —
                    # must not publish an Agent Card still claiming structured
                    # output. This call site read ``adapter.capabilities``, so
                    # the degradation hook was never consulted and the
                    # capability-mismatch detector had nothing to catch.
                    capabilities=adapter.effective_capabilities(),
                    skills=adapter.skills(),
                    host=self.config.settings.a2a_host,
                    port=self._next_port(),
                    card_path=self.config.settings.a2a_agent_card_path,
                    on_message=lambda message: self._on_inbound(lane, adapter, message),
                    fetch_task=self.fetch_task,
                    cancel_task=self.cancel_task,
                )
                await server.start()
                from openburrow.a2a.card.builder import BASE_SKILLS, ROLE_SKILLS

                declared_ids = [sk.id for sk in BASE_SKILLS]
                declared_ids.extend(sk.id for sk in ROLE_SKILLS.get(LaneRole(str(lane.role)), ()))
                declared_ids.extend(sk.id for sk in adapter.skills())
                lane.declared_skills = sorted(set(declared_ids))
                lane.authority_scope = lane.authority_scope or _default_scope(role)

            # --- output pump ---------------------------------------------
            # An attached pane's output is on the user's screen, not ours; it
            # speaks to the room through its chat tools.
            reader_task = (
                None if attached else asyncio.create_task(self._pump_output(lane, adapter))
            )

            self._running[lane.id] = RunningLane(
                lane=lane, adapter=adapter, server=server, reader_task=reader_task
            )

        # --- briefing -------------------------------------------------------
        # After the adapter started, because delivery goes through the harness's
        # own input path; before the lane is persisted, so the ids the briefing
        # spent are written alongside the lane that spent them.
        # Not for a pane: typing the briefing would submit a prompt before its
        # human said anything. It gets the room rules from the chat MCP server's
        # instructions (and Claude Code also from its system prompt).
        if not attached:
            await self._brief_lane(lane, adapter, session)

        await self._persist_lane(lane)
        session.attach_lane(lane)
        await self._persist_session(session)

        # --- file watching -------------------------------------------------
        if worktree_path.exists():
            await self._watchers.watch(
                lane_id=lane.id,
                worktree=worktree_path,
                on_change=lambda change: self._on_file_change(lane, change),
                extra_ignore=self.config.repo.project.ignore_paths,
            )

        await self.bus.emit(
            event_type="lane.started",
            session_id=session.id,
            thread_id=session.thread_id,
            lane_id=lane.id,
            summary=f"lane '{name}' started ({harness})",
            payload=lane.model_dump(mode="json"),
        )
        log.info(
            "lane.started",
            lane_id=lane.id,
            name=name,
            harness=harness,
            a2a=lane.a2a_endpoint,
        )
        return lane

    async def _brief_lane(
        self, lane: Lane, adapter: HarnessAdapter, session: Session
    ) -> LaneBriefing:
        """Put the repository's accumulated knowledge in front of a starting lane.

        This is the integration point Stages 18 and 19 never had. The Brain and
        the lesson store both expose a ranked ``select_for_injection``, both are
        populated by their promotion paths, and until this method existed no code
        path called either one — so a lane started with an empty context no matter
        what the session had already learned. Complete, correct, unreachable: the
        declared-and-inert shape this project keeps finding in its own work.

        Two things are deliberately *not* done here.

        **The briefing is not a spawn argument.** It goes out through
        :meth:`~openburrow.adapters.base.HarnessAdapter.inject_message`, the same
        path an inbound A2A message takes. That path already knows how each
        harness accepts input — a PTY write for one, a structured hook for another
        — so a new harness gets briefings for free instead of needing a second
        implementation. It also puts the briefing on the bus, where a reel can
        show what a lane was told.

        **Nothing is invented when there is nothing to say.** An empty briefing is
        published as empty rather than filled with "no knowledge recorded yet".
        A lane told nothing and a lane told a placeholder are in the same
        position, and the placeholder would make the reel show an injection that
        carried no information — a number wrong in a plausible direction, which is
        the one thing this codebase consistently refuses to produce.

        Delivery failure does not stop the lane. A harness that accepts no input
        is a real problem, but not one this call should turn into a failed start:
        the lane is discoverable and the failure is published, so the operator
        sees a lane that started and was never briefed rather than no lane at all.

        The budgets are not parameters. Each store enforces its own hard cap and
        documents why it is enforced there rather than left to the caller to
        remember, so a second cap here would be a second policy that could
        disagree with the first.
        """
        with bind_context(session_id=lane.session_id, lane_id=lane.id):
            briefing = await assemble_lane_briefing(
                self.database,
                repo_id=(
                    "org"
                    if str(getattr(getattr(self.config, "brain", None), "scope", "repo")) == "org"
                    else repo_id_for(self.config.paths.repo_root)
                ),
                session_id=session.id,
                claims=list(lane.metadata.get("claims") or []),
            )
            # Written with the lane, so a later "did this lesson help?" can be
            # attributed without re-deriving what the lane was shown.
            lane.metadata["briefing"] = briefing.as_dict()

            payload: dict[str, object] = {**briefing.as_dict(), "delivered": False}
            if briefing.is_empty:
                payload["reason"] = "nothing recorded for this repository yet"
            else:
                try:
                    delivered = await adapter.inject_message(
                        _briefing_message(lane, session, briefing)
                    )
                except Exception as exc:
                    payload["reason"] = f"injection failed: {type(exc).__name__}"
                else:
                    payload["delivered"] = delivered
                    if delivered:
                        # Item 54's denominator, per lane: briefings (or inbound
                        # injections) that actually reached this lane. The pump
                        # pairs it with ``injections_actioned`` for the report.
                        lane.metadata["injections_delivered"] = (
                            int(lane.metadata.get("injections_delivered") or 0) + 1
                        )
                    if delivered:
                        # Item 217's denominator, driven from the only place that
                        # actually injects. It was a metric with no producer
                        # before this call site existed, which is how a dashboard
                        # reads zero and looks like a quiet system.
                        #
                        # Note the two counts measure different moments, on
                        # purpose. ``select_for_injection`` bumps each lesson's
                        # ``injection_count`` when it is *chosen*, because the
                        # store cannot know whether delivery will succeed and its
                        # eviction threshold is about being spent. This counter is
                        # bumped only on *arrival*. The two therefore differ by
                        # exactly the failed deliveries, which is a number worth
                        # being able to see rather than one worth hiding behind a
                        # shared name.
                        record_lesson_injection(len(briefing.lesson_ids))
                    else:
                        payload["reason"] = "the harness accepted no input"

            await self.bus.emit(
                event_type="lane.briefed",
                session_id=lane.session_id,
                thread_id=session.thread_id,
                lane_id=lane.id,
                summary=(
                    f"briefed {lane.name} with {len(briefing.brain_entry_ids)} brain "
                    f"entr{'y' if len(briefing.brain_entry_ids) == 1 else 'ies'} and "
                    f"{len(briefing.lesson_ids)} lesson(s)"
                ),
                payload=payload,
            )

            # The room briefing: who else is here, whose agent each one is and
            # what each is working on (group-chat plan, design consequence 3).
            # Delivered after the knowledge briefing so that one stays first in
            # the lane's input, and only when there is a peer to describe: a
            # lane alone in its session has nothing to say about a room, and
            # the house rules already reach it through its MCP server
            # instructions and (for Claude Code) the appended system prompt.
            peers = [r.lane for r in self.running_lanes(session.id) if r.lane.id != lane.id]
            if peers:
                from openburrow.adapters.room import lane_identity, room_context_text

                room_text = room_context_text(lane, peers)
                room_payload: dict[str, object] = {
                    "delivered": False,
                    "peers": [lane_identity(peer) for peer in peers],
                }
                try:
                    room_delivered = await adapter.inject_message(
                        _room_briefing_message(lane, session, room_text, peers)
                    )
                except Exception as exc:
                    room_payload["reason"] = f"injection failed: {type(exc).__name__}"
                else:
                    room_payload["delivered"] = room_delivered
                    if not room_delivered:
                        room_payload["reason"] = "the harness accepted no input"
                await self.bus.emit(
                    event_type="lane.room_briefed",
                    session_id=lane.session_id,
                    thread_id=session.thread_id,
                    lane_id=lane.id,
                    summary=(
                        f"told {lane.name} about {len(peers)} peer"
                        f"{'s' if len(peers) != 1 else ''} in the room"
                    ),
                    payload=room_payload,
                )
        return briefing

    @property
    def policy_gate(self) -> PolicyGate:
        """The gate, built once from the merged config.

        Built lazily and cached rather than constructed per lane, so the policy is
        read at a known moment and a mid-session edit to ``openburrow.yaml`` does
        not half-apply. ``repo_root`` is passed because policy paths are
        repository-relative while a spawn plan's working directory is absolute.
        """
        if self._gate is None:
            self._gate = PolicyGate(self.config.policy, repo_root=self.config.paths.repo_root)
        return self._gate

    async def _gate_spawn(self, lane: Lane, spec: SpawnSpec, *, role: str) -> None:
        """Run the policy gate on a finished spawn plan, before it executes.

        This is the call that turns the gate from a report into a gate. It was
        previously reachable only from ``burrow governance policy test``, which
        meant ``policy.enforce`` was read by nothing and
        :class:`~openburrow.core.errors.PolicyViolation` — documented as "the
        pre-execution policy gate blocked an action" — was exported and never
        raised.

        What it gates, precisely: **what OpenBurrow launches.** The argv and
        working directory of the harness. It does not see the commands that
        harness's agent runs later inside its own process, because there is no
        tool-call interception point yet. ``FEATURE_STATUS.md`` records that
        limitation rather than letting the roadmap's "inspect a command before it
        runs" imply more than it delivers.

        A denial raises when ``policy.enforce`` is true, so the lane does not
        start at all. A denial with ``enforce`` false is logged and published but
        allowed through — that is what "advisory" means, and it is reported as
        advisory rather than silently downgraded.
        """
        gate = self.policy_gate
        verdict = gate.check_argv(spec.command, cwd=str(spec.cwd), role=role)
        denied = verdict.action == "deny"

        if not denied and not verdict.would_require_approval:
            return

        payload = {
            **verdict.as_dict(),
            "lane_id": lane.id,
            "lane_name": lane.name,
            "harness": lane.harness,
            "enforced": gate.enforce,
        }
        await self.bus.emit(
            event_type="governance.policy_denied" if denied else "governance.approval_required",
            session_id=lane.session_id,
            lane_id=lane.id,
            summary=(
                f"policy denied lane '{lane.name}' ({verdict.matched_rule})"
                if denied
                else f"lane '{lane.name}' starts at {verdict.risk_tier} risk"
            ),
            payload=payload,
        )

        if denied and gate.enforce:
            log.error(
                "governance.policy_denied",
                lane_id=lane.id,
                harness=lane.harness,
                command=verdict.command,
                matched_rule=verdict.matched_rule,
            )
            raise PolicyViolation(
                f"policy denied starting lane {lane.name!r}: {verdict.reason()}",
                hint=(
                    "Run `burrow governance policy test "
                    f"{verdict.command!r} --role {role}` to see the rule, or set "
                    "policy.enforce=false to make the gate advisory."
                ),
                context=payload,
            )

        if denied:
            log.warning(
                "governance.policy_denied_advisory",
                lane_id=lane.id,
                matched_rule=verdict.matched_rule,
                hint="policy.enforce is false, so the lane was started anyway.",
            )
        else:
            # Item 171: a high-risk spawn is now a blocking approval, not just a
            # recorded flag. When there is no database (unit tests of the gate
            # in isolation) the event above remains the whole effect; a live
            # daemon creates the ApprovalRequest and waits for a human.
            if self.database is None:
                log.warning(
                    "governance.approval_required",
                    lane_id=lane.id,
                    risk_tier=verdict.risk_tier,
                    matched_rule=verdict.matched_rule,
                    hint="no database attached; approval recorded only.",
                )
                return
            await self._await_spawn_approval(lane, verdict, payload)

    async def _await_spawn_approval(self, lane: Lane, verdict: object, payload: dict) -> None:
        """Create an approval request and pause the lane until a human answers.

        Items 171/173/177/179: the lane's spawn is blocked on the approval
        store, the timeout policy is honoured, and CI auto-denies by default
        unless an explicit override is configured.
        """
        settings = self.config.settings
        raw_command = getattr(verdict, "command", "")
        action = " ".join(raw_command) if isinstance(raw_command, list) else str(raw_command or "")
        timeout_s = int(getattr(settings, "approvals_timeout_s", 900) or 0)
        on_timeout = str(getattr(settings, "approvals_on_timeout", "deny") or "deny")
        # ``CI=false`` is a common local .env line; bool("false") is True and
        # would auto-deny every risky spawn on a developer machine (found when
        # litellm's load_dotenv leaked .env into the chaos test run).
        ci_value = os.environ.get("CI", "").strip().lower()
        ci = ci_value in {"1", "true", "yes"} and bool(
            getattr(settings, "approvals_ci_auto_deny", True)
        )
        reason_fn = getattr(verdict, "reason", None)
        reason = reason_fn() if callable(reason_fn) else str(getattr(verdict, "reason", ""))
        request = ApprovalRequest.for_action(
            session_id=lane.session_id,
            lane_id=lane.id,
            action=action or lane.name,
            action_kind="spawn",
            risk_tier=str(getattr(verdict, "risk_tier", "high")),
            reason=reason,
            timeout_s=timeout_s,
            on_timeout=on_timeout,
            task_owner=lane.owner,
            affected_paths=list(payload.get("affected_paths") or []),
            preview=reason,
        )
        async with self.database.session() as db_session:
            await Repository(db_session).save(request)

        await self.bus.emit(
            event_type="approval.awaiting",
            session_id=lane.session_id,
            lane_id=lane.id,
            priority="blocking",
            summary=f"approval needed before lane {lane.name!r} starts: {request.action[:120]}",
            payload=request.model_dump(mode="json"),
        )

        if ci:
            async with self.database.session() as db_session:
                repo = Repository(db_session)
                request.deny(by="ci-auto-deny", note="CI auto-denied a risky spawn")
                await repo.save(request)
            await self.bus.emit(
                event_type="approval.resolved",
                session_id=lane.session_id,
                lane_id=lane.id,
                summary=f"approval {request.id} denied in CI",
                payload=request.model_dump(mode="json"),
            )
            raise PolicyViolation(
                f"approval required for lane {lane.name!r} and CI auto-denies by default",
                hint="Run interactively or approve the request explicitly.",
                context={"approval_id": request.id, **payload},
            )

        deadline = time.monotonic() + timeout_s if timeout_s else None
        # Item 252: chaos can hang the approval indefinitely. A hung approval
        # must also stop the expiry sweep in approvals.list from timing it out,
        # otherwise "hang" only hangs the waiter while another path resolves it.
        if self._chaos_engine is not None and self._chaos_engine.approval_should_hang(lane.id):
            deadline = None
            request.expires_at = None
            async with self.database.session() as db_session:
                await Repository(db_session).save(request)
        escalated = False
        while True:
            await asyncio.sleep(0.2)
            async with self.database.session() as db_session:
                current = await Repository(db_session).get(ApprovalRequest, request.id)
            if current is None:
                raise PolicyViolation("approval request disappeared before it was answered")
            if current.status.value in {"approved", "approved_edited"}:
                log.info(
                    "governance.approval_granted",
                    lane_id=lane.id,
                    approval_id=current.id,
                    by=current.responded_by,
                )
                return
            if current.status.value in {"denied", "timed_out"}:
                raise PolicyViolation(
                    f"approval {current.id} was {current.status.value} for lane {lane.name!r}",
                    hint="Approve the request with `burrow governance approvals respond`.",
                    context={"approval_id": current.id, **payload},
                )
            if current.status.value == "escalated":
                continue
            if deadline is not None and time.monotonic() > deadline:
                if on_timeout == "deny":
                    async with self.database.session() as db_session:
                        repo = Repository(db_session)
                        current.time_out()
                        await repo.save(current)
                    await self.bus.emit(
                        event_type="approval.resolved",
                        session_id=lane.session_id,
                        lane_id=lane.id,
                        summary=f"approval {current.id} timed out (deny)",
                        payload=current.model_dump(mode="json"),
                    )
                    raise PolicyViolation(
                        f"approval {current.id} timed out for lane {lane.name!r}",
                        context={"approval_id": current.id, **payload},
                    )
                if on_timeout == "escalate" and not escalated:
                    escalated = True
                    async with self.database.session() as db_session:
                        repo = Repository(db_session)
                        current.escalate(
                            to=[str(getattr(settings, "governance_human_id", "human"))],
                            note="timed out; escalated to human owners",
                        )
                        await repo.save(current)
                    await self.bus.emit(
                        event_type="approval.escalated",
                        session_id=lane.session_id,
                        lane_id=lane.id,
                        priority="blocking",
                        summary=f"approval {current.id} escalated after timeout",
                        payload=current.model_dump(mode="json"),
                    )
                    deadline = None

    def _allocate_lane_port(self, base: int) -> int:
        """Reserve one free localhost port for an adapter's own server.

        Scans from the adapter's configured base and falls back to an
        OS-assigned ephemeral port when the block is exhausted: a harness that
        runs a server cannot be told to bind port 0, because the adapter would
        then have no way to learn which port the OS chose (unlike the A2A
        server, which reads its own bound port back).
        """
        used = {rl.server.port for rl in self._running.values() if rl.server is not None}
        span = max(1, int(self.config.settings.a2a_port_range))
        for offset in range(span):
            candidate = base + offset
            if candidate in used or candidate in self._lane_ports:
                continue
            if _port_is_free(self.config.settings.a2a_host, candidate):
                self._lane_ports.add(candidate)
                return candidate
        import socket

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind((self.config.settings.a2a_host, 0))
            ephemeral = int(probe.getsockname()[1])
        self._lane_ports.add(ephemeral)
        return ephemeral

    def _next_port(self) -> int:
        base = self.config.settings.a2a_port_base
        used = {rl.server.port for rl in self._running.values() if rl.server is not None}
        for offset in range(self.config.settings.a2a_port_range):
            candidate = base + offset
            # `used` only knows this daemon's lanes. A second daemon (another
            # repo) or any other program may hold the port, so try to bind.
            if candidate not in used and _port_is_free(self.config.settings.a2a_host, candidate):
                return candidate
        return 0  # let the OS pick rather than failing to start

    async def stop_lane(self, lane_id: str, *, reason: str = "") -> bool:
        running = self._running.pop(lane_id, None)
        if running is None:
            return False
        recorder = self._recorders.get(running.lane.session_id)
        if recorder is not None:
            recorder.lane_stopped(lane_id, reason=reason)

        with bind_context(lane_id=lane_id):
            if running.reader_task is not None:
                running.reader_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await running.reader_task

            if running.server is not None:
                await running.server.stop()

            await self._watchers.unwatch(lane_id)

            try:
                await running.adapter.stop()
            except Exception as exc:
                log.warning("lane.stop_failed", lane_id=lane_id, error=str(exc))

            running.lane.status = LaneStatus.STOPPED
            running.lane.stopped_at = now()
            await self._persist_lane(running.lane)

        await self.bus.emit(
            event_type="lane.stopped",
            session_id=running.lane.session_id,
            lane_id=lane_id,
            summary=f"lane stopped: {reason or 'requested'}",
        )
        log.info("lane.stopped", lane_id=lane_id, reason=reason)
        return True

    async def close_session(
        self, session_id: str, *, status: SessionStatus = SessionStatus.COMPLETED
    ) -> Session:
        session = await self.get_session(session_id)
        for lane_id in list(session.lanes):
            await self.stop_lane(lane_id, reason="session closed")

        recorder = self._recorders.pop(session.id, None)
        if recorder is not None:
            recorder.close()
        if self.config.settings.worktree_cleanup == "on-session-end":
            await self._cleanup_worktrees(session)

        session.close(status)
        await self._persist_session(session)
        await self.bus.emit(
            event_type="session.closed",
            session_id=session.id,
            thread_id=session.thread_id,
            summary=f"session closed ({status})",
            payload=session.summary(),
        )
        return session

    async def _cleanup_worktrees(self, session: Session) -> None:
        git_bin = self.config.settings.git_bin
        repo_root = self.config.paths.repo_root
        for lane_id in session.lanes:
            path = self.config.paths.lane_worktree(lane_id)
            if path.exists():
                removed = await remove_worktree(git_bin, repo_root, path)
                if not removed:
                    shutil.rmtree(path, ignore_errors=True)
        for extra in session.extra_branches:
            folder = "_".join(extra.replace("/", "_").split())[:60] or "extra"
            extra_path = self.config.paths.worktree_root / f"branch-{folder}"
            if extra_path.exists():
                await remove_worktree(git_bin, repo_root, extra_path)

    # --- lookups -----------------------------------------------------------
    async def get_session(self, reference: str) -> Session:
        if reference in self._sessions:
            return self._sessions[reference]
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            session = await repo.find_session(reference)
        if session is None:
            raise SessionNotFoundError(
                f"no session matching {reference!r}",
                hint="Run `burrow session list` to see open sessions.",
                context={"reference": reference},
            )
        self._sessions[session.id] = session
        return session

    async def get_lane(self, session_id: str, reference: str) -> Lane:
        for running in self._running.values():
            if running.lane.session_id == session_id and reference in (
                running.lane.id,
                running.lane.name,
            ):
                return running.lane
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            lane = await repo.find_lane(session_id, reference)
        if lane is None:
            raise LaneNotFoundError(
                f"no lane matching {reference!r} in session {session_id}",
                hint="Run `burrow session show <session>` to list lanes.",
                context={"reference": reference, "session_id": session_id},
            )
        return lane

    def set_admission_paused(self, paused: bool, *, reason: str = "") -> None:
        """Item 66: brake new lane starts while the daemon is over its caps."""
        self.admission_paused = bool(paused)
        self.admission_pause_reason = reason if paused else ""

    def running_lanes(self, session_id: str = "") -> list[RunningLane]:
        values = list(self._running.values())
        if session_id:
            return [r for r in values if r.lane.session_id == session_id]
        return values

    # --- supervision -------------------------------------------------------
    async def _supervise(self) -> None:
        """Heartbeat, restart, and timeout lanes.

        Runs forever. Every failure inside the loop is caught and logged rather
        than propagated, because a supervisor that dies on the first unexpected
        error is not a supervisor.
        """
        while True:
            try:
                await asyncio.sleep(HEARTBEAT_INTERVAL_S)
                for running in list(self._running.values()):
                    await self._check_lane(running)
                if self.recovery is not None:
                    await self.recovery.requeue_orphans(older_than_s=self._orphan_threshold_s())
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log.error("supervisor.error", error=str(exc))

    def _orphan_threshold_s(self) -> int:
        """Stale-heartbeat window: the widest lane timeout, with a floor.

        Requeueing a lane that is merely slow is the failure mode to avoid — a
        lane with a 900s idle timeout must not be declared orphaned at 60s — so
        the threshold is derived from the running lanes rather than hard-coded.
        """
        timeouts = [r.lane.idle_timeout_s for r in self._running.values() if r.lane.idle_timeout_s]
        return max(timeouts, default=60)

    def _chaos(self) -> ChaosEngine | None:
        """The daemon's chaos engine, when armed. Consulted at injection points."""
        return self._chaos_engine

    async def _check_lane(self, running: RunningLane) -> None:
        lane = running.lane
        lane.heartbeat()

        # The beat has to reach the *record*, not just the object. Orphan
        # detection reads lanes back from the database, so a heartbeat that only
        # ever lived in memory was invisible to the one check meant to notice a
        # lane going quiet — and it concluded "dead". Suppressed and logged
        # rather than raised, because a database hiccup must not end supervision
        # for every other lane.
        with contextlib.suppress(Exception):
            await self._record_heartbeat(lane)

        # Chaos injection point: a scripted kill is indistinguishable from a
        # real crash to everything downstream, which is the point (item 249).
        # The stop is via the adapter's own `stop`, not a private attribute —
        # poking `_started` from outside the adapter is how the mock and the
        # real adapters come to disagree about what "crashed" means.
        chaos = self._chaos_engine
        if chaos is not None and chaos.should_kill(lane.id):
            log.warning("chaos.kill_lane", lane_id=lane.id)
            with contextlib.suppress(Exception):
                await running.adapter.stop(force=True)

        if self.recovery is not None:
            await self.recovery.check_lane(running)

        if not running.adapter.is_running:
            # A lane already given up on stays listed (so its error stays
            # readable) but must not be "crashed" again on every heartbeat --
            # that is what flooded the bus with lane.crashed every 5s.
            if not running.retired:
                await self._handle_crash(running)
            return

        if lane.budget_exceeded:
            log.warning("lane.budget_exceeded", lane_id=lane.id, runtime=lane.runtime_seconds)
            await self.stop_lane(lane.id, reason="exceeded max runtime")

    async def _retire_dead_lane(self, running: RunningLane) -> None:
        """Mark a lane STOPPED and take down its A2A server.

        A stopped lane whose server kept listening still advertised a live
        endpoint and held its port, so the next daemon to pick that port talked
        to a corpse.
        """
        lane = running.lane
        running.retired = True
        lane.status = LaneStatus.STOPPED
        if running.server is not None:
            with contextlib.suppress(Exception):
                await running.server.stop()
            running.server = None
        lane.a2a_endpoint = ""
        lane.agent_card_url = ""
        await self._persist_lane(lane)

    async def _handle_crash(self, running: RunningLane) -> None:
        """Apply the configured restart policy when a harness dies.

        ``backoff`` is the default because the most common crash cause is a
        transient provider error, and immediate restart turns one outage into a
        tight loop that burns the remaining budget.
        """
        lane = running.lane
        policy = self.config.adapters.crash_restart
        lane.status = LaneStatus.CRASHED
        # Item 215: retry rate is the signal that a harness or provider is
        # unreliable; it is only meaningful if counted at the single choke point
        # every retry passes through. Labelled by outcome so "we restart a lot"
        # and "restarting stopped working" are separable — the second is the one
        # that needs a human, and an unlabelled counter hides it inside the
        # first.
        record_retry("attempted")
        if self.recovery is not None:
            # Item 166: a structured crash record goes through the recovery
            # manager, which also keeps the per-lane ring buffer the CLI reads.
            await self.recovery.record_crash(
                running,
                reason="harness process exited",
                exit_code=running.adapter.returncode,
            )

        # The harness's own last stderr line is usually the actual reason
        # ("SystemRoot is not set", "not logged in"). Scrubbed: it goes to the bus.
        reason = (
            scrub_secrets(running.adapter.stderr_tail[-1]) if running.adapter.stderr_tail else ""
        )
        summary = f"harness exited with code {running.adapter.returncode}"
        if reason:
            summary = f"{summary}: {reason[:300]}"
        await self.bus.emit(
            event_type="lane.crashed",
            session_id=lane.session_id,
            lane_id=lane.id,
            summary=summary,
            payload={
                "exit_code": running.adapter.returncode,
                "stderr_tail": [scrub_secrets(x) for x in running.adapter.stderr_tail],
            },
        )
        # A harness that dies the same way twice will die that way again; a
        # third restart only repeats the crash. Stop and wait for a human.
        repeated = bool(reason) and reason == running.last_crash_reason
        running.last_crash_reason = reason
        # Persisted on the lane so `session show` and `ask --wait` can say why,
        # instead of a bare "stopped".
        lane.metadata["last_error"] = summary

        if policy == "never" or repeated or lane.restarts >= self.config.adapters.max_restarts:
            log.error("lane.dead", lane_id=lane.id, restarts=lane.restarts, policy=policy)
            record_retry("exhausted")
            await self._retire_dead_lane(running)
            # The restart policy is exhausted: the dead-letter path (item 163)
            # records the failure and stops trying. A dead-lettered lane waits
            # for a human — `burrow session resume` — not for another attempt.
            if self.recovery is not None:
                await self.recovery.record_task_failure(
                    lane, error=f"restart policy exhausted ({policy})"
                )
            return

        if policy == "once" and lane.restarts >= 1:
            await self._retire_dead_lane(running)
            return

        delay = min(30.0, 2.0**lane.restarts) if policy == "backoff" else 0.0
        lane.restarts += 1
        log.warning("lane.restarting", lane_id=lane.id, attempt=lane.restarts, delay_s=delay)
        if delay:
            await asyncio.sleep(delay)

        try:
            await running.adapter.restart(lane)
            # Item 253: a restart must reattach the output pump. The pump read
            # loop exits while the adapter is briefly stopped, so without a new
            # task the restarted lane was alive on paper and silent on the bus.
            if running.reader_task is not None:
                running.reader_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await running.reader_task
            running.reader_task = asyncio.create_task(self._pump_output(lane, running.adapter))
            lane.status = LaneStatus.IDLE
            record_retry("succeeded")
            if self.recovery is not None:
                self.recovery.record_task_success(lane)
            await self.bus.emit(
                event_type="lane.restarted",
                session_id=lane.session_id,
                lane_id=lane.id,
                summary=f"restart attempt {lane.restarts}",
            )
        except Exception as exc:
            log.error("lane.restart_failed", lane_id=lane.id, error=str(exc))
            lane.status = LaneStatus.STOPPED
        await self._persist_lane(lane)

    # --- bus wiring --------------------------------------------------------
    async def _pump_output(  # noqa: PLR0912
        self, lane: Lane, adapter: HarnessAdapter
    ) -> None:
        """Read harness output, buffer it, and publish the interesting parts."""
        try:
            async for output in adapter.read_output():
                # Chaos injection point: corrupt structured output so the
                # fallback parser and the dead-letter path get real traffic
                # (item 251). Applied to the copy that gets classified, not to
                # the buffered original — the record of what the harness
                # actually said must stay honest.
                chaos = self._chaos_engine
                if chaos is not None and output.text:
                    corrupted = chaos.malform_output(lane.id, output.text)
                    if corrupted != output.text:
                        # Mutated in place: everything downstream — the buffer,
                        # the classifier, the bus — should see the corrupted
                        # stream exactly as a real malformed harness would have
                        # produced it, with no second copy to drift.
                        output.text = corrupted
                adapter.buffer_output(output)
                recorder = self._recorders.get(lane.session_id)
                if recorder is not None and output.text:
                    with contextlib.suppress(Exception):
                        recorder.lane_output(lane.id, output.text)
                if output.text and scan_for_secrets(output.text):
                    await self.bus.emit(
                        event_type="governance.flag",
                        session_id=lane.session_id,
                        lane_id=lane.id,
                        priority="blocking",
                        summary=f"secret-looking token in {lane.name} output scrubbed",
                        payload={"kind": "secret_in_message", "output_kind": output.kind},
                    )
                    output.text = scrub_secrets(output.text)
                if output.kind == "tool-call" and output.text.strip():
                    # Item 190's evidence trail: the detector compares what a
                    # lane *touched* against what it *said* it would touch, and
                    # the pump is the only place that sees the touches. Rolling
                    # window — the last N calls describe current behaviour; the
                    # full history describes a session that no longer exists.
                    recent = lane.metadata.setdefault("tool_calls", [])
                    recent.append(output.text[:500])
                    del recent[:-50]
                if output.kind in {"plan", "diff", "result"}:
                    skill = {"plan": "plan", "diff": "implement", "result": "implement"}[
                        output.kind
                    ]
                    if skill not in lane.observed_skills:
                        lane.observed_skills.append(skill)
                        detection = detect_capability_mismatch(lane)
                        if detection.flagged:
                            await self.bus.emit(
                                event_type="governance.flag",
                                session_id=lane.session_id,
                                lane_id=lane.id,
                                summary=detection.summary,
                                payload=detection.detail,
                            )
                if output.kind == "plan" and output.text.strip():
                    await self._capture_plan_output(lane, output.text)
                    # Item 190's *disclosure* half, finally recorded. The
                    # adversarial-intent check reads ``stated_intent`` from this
                    # metadata key, and until the pump wrote it the detector
                    # compared tool calls against an empty string — noisy by
                    # construction, per its own comment. A lane's plan is what
                    # it said it would do; first plan wins, later ones refine.
                    lane.metadata.setdefault("stated_intent", output.text[:500])
                if output.artifacts:
                    lane.metadata.setdefault("artifacts", [])
                    lane.metadata["artifacts"] = [
                        *(lane.metadata.get("artifacts") or []),
                        *[a.model_dump(mode="json") for a in output.artifacts],
                    ][-100:]

                usage = adapter.parse_usage(output.text)
                if usage and lane is not None:
                    tokens = int(usage.get("input", usage.get("prompt", 0)) or 0) + int(
                        usage.get("output", usage.get("completion", 0)) or 0
                    )
                    lane.record_usage(
                        tokens_in=int(usage.get("input", usage.get("prompt", 0)) or 0),
                        tokens_out=int(usage.get("output", usage.get("completion", 0)) or 0),
                    )
                    # Item 214: per-session token/cost attribution. Exported via
                    # Prometheus; the per-lane ledger stays the source of truth.
                    record_usage(lane.session_id, tokens)

                # The adapter owns the "is this worth broadcasting" decision.
                # ``translate_output`` is documented as exactly that hook — it
                # knows which kinds a harness can produce and which of those
                # carry information — and it was called by nothing in production
                # code, only by tests. This loop kept its own hardcoded set
                # instead, and the two had drifted: the adapter broadcasts
                # ``status``, the daemon did not, so a lane's state reports were
                # dropped at the last step after being classified correctly.
                #
                # The daemon still builds its own event shape, because it is
                # emitting to the *event* bus for observability rather than
                # sending an A2A message to another lane. So it uses the
                # adapter's decision, not the adapter's message. Two copies of
                # one decision is one copy too many, and the copy that drifts is
                # always the one nothing reads.
                with span(
                    "adapter.translate",
                    **{"lane.name": lane.name, "output.kind": output.kind},
                ):
                    translated = adapter.translate_output(output)
                if translated is None:
                    continue
                if output.terminal and output.kind in {"result", "status"}:
                    # Item 162's trigger: the pump marks "this lane just claimed
                    # success", and the supervisor's silent-failure check reads
                    # it on the next heartbeat. Kept out of the recovery module
                    # because only the pump sees harness output arrive.
                    lane.metadata["just_finished"] = True
                await self.bus.emit(
                    event_type=f"lane.output.{output.kind}",
                    session_id=lane.session_id,
                    thread_id=lane.session_id,
                    lane_id=lane.id,
                    summary=output.text[:200],
                    payload=output.to_bus_payload(),
                )
                # Item 218: harness output volume, by kind. Counted after the
                # emit succeeds, so the metric reflects what actually shipped.
                record_lane_output(output.kind)
                self._maybe_record_lesson_hit(lane, output)
                self._classify_lesson_from_output(lane, output)
                if output.text and adapter.detect_usage_limit(output.text):
                    await self._handle_usage_limit(lane)
                if output.terminal and output.kind in {"result", "error", "status"}:
                    await self._settle_lane_tasks(lane, output)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.error("lane.output_pump_failed", lane_id=lane.id, error=str(exc))

    def _on_task_change(self, task: A2ATask, state: TaskState) -> None:
        """Sync the linked plan step when a task changes state (item 122)."""
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task_handle = loop.create_task(self._sync_plan_step(task, state))
        self._task_refs.add(task_handle)
        task_handle.add_done_callback(self._task_refs.discard)

    async def _sync_plan_step(self, task: A2ATask, state: TaskState) -> None:
        if not task.step_id:
            return
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(task.session_id)
            if plan is None:
                return
            step = plan.step(task.step_id)
            if step is None:
                return
            if task.id and task.id not in step.task_ids:
                step.task_ids.append(task.id)
            value = str(state)
            if value == "working":
                if step.status in {StepStatus.PENDING, StepStatus.CLAIMED, StepStatus.BLOCKED}:
                    if task.assignee_lane and not step.owner_lane:
                        step.claim(task.assignee_lane)
                    step.start()
            elif value in {"input_required", "auth_required"}:
                step.status = StepStatus.BLOCKED
                step.touch()
            elif value == "completed":
                step.complete()
            elif value in {"failed", "rejected"}:
                step.fail(reason=task.error or "task failed")
            elif value == "canceled":
                step.fail(reason="task canceled")
            await repo.save_plan(plan)
        await self.bus.emit(
            event_type="plan.step_updated",
            session_id=task.session_id,
            task_id=task.id,
            task_state=str(state),
            summary=f"step {step.title!r} -> {step.status}",
            payload=step.model_dump(mode="json"),
        )

    async def _capture_plan_output(self, lane: Lane, text: str) -> None:
        """Item 119: parse a harness's plan output into the plan store."""
        titles: list[str] = []
        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or line.startswith("```"):
                continue
            match = re.match(r"^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+)$", line)
            if match:
                title = match.group(1).strip()
                if title and title.casefold() not in {t.casefold() for t in titles}:
                    titles.append(title[:300])
        if not titles:
            return
        try:
            async with self.database.session() as db_session:
                repo = Repository(db_session)
                plan = await repo.plan_for_session(lane.session_id)
                if plan is None:
                    plan = Plan(
                        session_id=lane.session_id,
                        title=f"{lane.name} plan",
                        source="harness",
                        source_lane=lane.id,
                    )
                existing = {step.title.casefold() for step in plan.steps}
                new_steps = [PlanStep(title=t) for t in titles if t.casefold() not in existing]
                if not new_steps:
                    return
                plan.source = "harness"
                plan.source_lane = lane.id
                plan.snapshot()
                for step in new_steps:
                    plan.add_step(step, announce=False)
                await repo.save_plan(plan)
                session = await repo.get(Session, lane.session_id)
                if session is not None and not session.plan_id:
                    session.plan_id = plan.id
                    await repo.save(session)
            await self.bus.emit(
                event_type="plan.captured",
                session_id=lane.session_id,
                lane_id=lane.id,
                summary=f"parsed {len(new_steps)} plan step(s) from {lane.name}",
                payload={"steps": [s.model_dump(mode="json") for s in new_steps]},
            )
        except Exception as exc:
            log.warning("plan.capture_failed", lane_id=lane.id, error=str(exc))

    async def _handle_usage_limit(self, lane: Lane) -> None:
        """Item 98: a usage-limit hit triggers involuntary takeover/handoff."""
        if lane.metadata.get("usage_limit_handled"):
            return
        lane.metadata["usage_limit_handled"] = True
        await self.bus.emit(
            event_type="lane.usage_limit",
            session_id=lane.session_id,
            lane_id=lane.id,
            priority="blocking",
            summary=f"{lane.name} hit its usage limit — reassigning owned steps",
            payload={"lane_id": lane.id, "harness": lane.harness},
        )
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(lane.session_id)
            if plan is None:
                return
            candidates = [
                r.lane
                for r in self.running_lanes(lane.session_id)
                if r.lane.id != lane.id and r.lane.status.value in {"idle", "watching", "working"}
            ]
            if not candidates:
                return
            target = candidates[0]
            for step in plan.steps:
                if step.owner_lane != lane.id or step.is_done:
                    continue
                step.handoff(target.id)
                await self.bus.emit(
                    event_type="handoff.executed",
                    session_id=lane.session_id,
                    thread_id=lane.session_id,
                    lane_id=target.id,
                    summary=(
                        f"usage-limit takeover: {step.title!r} from {lane.name} to {target.name}"
                    ),
                    payload={
                        "step_id": step.id,
                        "from_lane": lane.id,
                        "to_lane": target.id,
                        "reason": "usage limit",
                        "forced": True,
                    },
                )
            await repo.save_plan(plan)

    def _classify_lesson_from_output(self, lane: Lane, output: HarnessOutput) -> None:
        """Items 141/142: after a step, promote a reusable lesson (not noise)."""
        if output.kind not in {"result", "error"} or not output.text.strip():
            return
        text = output.text.strip()
        markers = ("lesson:", "gotcha:", "note to future", "workaround:", "root cause:")
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        picked = next((line for line in lines if any(m in line.casefold() for m in markers)), "")
        if not picked and output.kind != "error":
            return
        title = (picked or lines[0])[:120]
        body = text[:800]
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task_handle = loop.create_task(self._promote_classified_lesson(lane, title, body))
        self._task_refs.add(task_handle)
        task_handle.add_done_callback(self._task_refs.discard)

    async def _promote_classified_lesson(self, lane: Lane, title: str, body: str) -> None:
        from openburrow.brain import LessonCandidate, LessonStore
        from openburrow.core.models import Lesson
        from openburrow.governance import detect_poisoned_lesson

        detection = detect_poisoned_lesson(Lesson(title=title or "lesson", body=body))
        if detection.flagged:
            await self.bus.emit(
                event_type="lesson.promotion_refused",
                session_id=lane.session_id,
                lane_id=lane.id,
                summary=f"classifier refused poisoned lesson: {detection.summary}",
                payload=detection.detail,
            )
            return
        candidate = LessonCandidate(
            title=title,
            body=body,
            trigger=str(lane.metadata.get("stated_intent") or "")[:200],
            remedy="",
            source_lane=lane.id,
            source_harness=lane.harness,
            promoted_by="classifier",
            tags=["auto-classified"],
        )
        try:
            kid = (
                "org"
                if str(getattr(getattr(self.config, "brain", None), "scope", "repo")) == "org"
                else repo_id_for(self.config.paths.repo_root)
            )
            store = LessonStore(self.database, repo_id=kid)
            lesson = await store.promote(candidate, session_id=lane.session_id)
        except Exception as exc:
            log.warning("lesson.classifier_failed", error=str(exc))
            return
        await self.bus.emit(
            event_type="lesson.promoted",
            session_id=lane.session_id,
            lane_id=lane.id,
            summary=f"classifier promoted lesson: {lesson.title}",
            payload=lesson.model_dump(mode="json"),
        )

    async def _settle_lane_tasks(self, lane: Lane, output: HarnessOutput) -> None:
        """Complete/fail open A2A tasks when the lane reports a terminal result."""
        async with self.database.session() as db_session:
            open_tasks = await Repository(db_session).open_tasks(lane.session_id)
        for task in open_tasks:
            if task.assignee_lane != lane.id:
                continue
            if task.state == TaskState.INPUT_REQUIRED:
                await self.lifecycle.resume(task, note="lane produced a reply")
            if task.state not in {TaskState.WORKING, TaskState.SUBMITTED}:
                continue
            if output.kind == "error":
                await self.lifecycle.fail(task, error=output.text[:400])
            else:
                await self.lifecycle.complete(task, summary=output.text[:400])
            # Item 103: completing a delegated task resolves its parent task.
            if task.parent_task_id:
                parent = await self.fetch_task(task.parent_task_id)
                if parent is not None and parent.is_open:
                    if parent.state == TaskState.INPUT_REQUIRED:
                        await self.lifecycle.resume(parent, note="child task finished")
                    if parent.state in {TaskState.WORKING, TaskState.SUBMITTED}:
                        if output.kind == "error":
                            await self.lifecycle.fail(parent, error=output.text[:400])
                        else:
                            await self.lifecycle.complete(parent, summary=output.text[:400])

    # --- metrics -----------------------------------------------------------
    @staticmethod
    def _maybe_record_lesson_hit(lane: Lane, output: HarnessOutput) -> None:
        """Attribute a lane's later output to the lessons it was briefed with.

        This is the producer item 217's numerator never had: ``record_lesson_hit``
        existed, and nothing called it, so the hit-rate metric read 0 forever and
        looked like lessons never helped. The attribution is a *detector* in the
        ADR 0009 sense — recall-oriented, allowed to be noisy. A hit is a
        structured output (a plan, a diff, a result — not progress chatter) whose
        text shares a distinctive token with a lesson the lane was briefed on.
        Recorded once per lane per lesson, because the same fix appearing in ten
        later outputs is one lesson working, not ten.

        The alternative — declaring the metric unreachable and deleting it —
        would be honest about the wiring but would discard the one signal that
        says whether Stage 10 is worth its cost. This is the middle path: a
        number that can over-count, never one that fabricates.
        """
        briefing = lane.metadata.get("briefing") or {}
        titles = [str(t) for t in (briefing.get("lesson_titles") or []) if t]
        if not titles:
            return
        text = output.text.casefold()
        if not text.strip() or output.kind not in {"plan", "diff", "result", "error"}:
            return
        counted: list[str] = list(lane.metadata.get("lesson_hits") or [])
        matched = False
        for title in titles:
            if title in counted:
                continue
            tokens = {t for t in title.casefold().split() if len(t) >= 6}
            if tokens and any(token in text for token in tokens):
                counted.append(title)
                matched = True
        if not matched:
            return
        lane.metadata["lesson_hits"] = counted
        lane.metadata["injections_actioned"] = (
            int(lane.metadata.get("injections_actioned") or 0) + 1
        )
        record_lesson_hit()

    async def _reel_loop(self) -> None:
        """Feed bus events into the per-session reel recorders (item 148)."""
        if self._reel_sub is None:
            return
        try:
            async for event in self.bus.listen(self._reel_sub, idle_timeout=None):
                sid = str(event.get("session_id") or "")
                recorder = self._recorders.get(sid)
                if recorder is not None:
                    with contextlib.suppress(Exception):
                        recorder.record_bus_event(event)
        except asyncio.CancelledError:
            return
        except Exception as exc:
            log.error("reel.loop_failed", error=str(exc))

    def record_lane_input(self, lane: Lane, text: str) -> None:
        recorder = self._recorders.get(lane.session_id)
        if recorder is not None:
            with contextlib.suppress(Exception):
                recorder.lane_input(lane.id, text)

    async def _on_inbound(
        self, lane: Lane, adapter: HarnessAdapter, message: BusMessage
    ) -> A2ATask | None:
        # Item 212: trace the A2A receive path.
        with span("a2a.receive", **{"lane.name": lane.name, "a2a.intent": str(message.intent)}):
            return await self._on_inbound_impl(lane, adapter, message)

    async def _on_inbound_impl(  # noqa: PLR0912
        self, lane: Lane, adapter: HarnessAdapter, message: BusMessage
    ) -> A2ATask | None:
        """Handle a message arriving at a lane's A2A endpoint.

        Wired end to end: rate limit -> governance (impersonation, delegation
        authority, cross-boundary audit) -> A2A task lifecycle -> injector.
        """
        with bind_context(session_id=lane.session_id, lane_id=lane.id):
            # --- item 49: rate/frequency limiting -------------------------
            limit = int(getattr(self.config.bus, "rate_limit_per_min", 60) or 0)
            if limit > 0:
                now_s = time.monotonic()
                window = self._inbound_times.setdefault(lane.id, deque())
                while window and now_s - window[0] > 60.0:
                    window.popleft()
                if len(window) >= limit:
                    await self.bus.emit(
                        event_type="bus.rate_limited",
                        session_id=lane.session_id,
                        lane_id=lane.id,
                        summary=f"inbound A2A message rate limit reached for {lane.name}",
                        payload={"limit_per_min": limit, "sender": message.sender_lane},
                    )
                    return None
                window.append(now_s)

            # --- items 201/206/247: scrub secrets; refuse poisoned messages -
            if scan_for_secrets(message.body) or scan_for_secrets(
                str(message.payload.get("capability") or "")
            ):
                await self.bus.emit(
                    event_type="governance.flag",
                    session_id=lane.session_id,
                    lane_id=lane.id,
                    priority="blocking",
                    summary=f"secret-looking token in message to {lane.name} scrubbed",
                    payload={"kind": "secret_in_message", "sender": message.sender_lane},
                )
                message.body = scrub_secrets(message.body)
                message.scrubbed = True
            injection = detect_injection(message.body)
            if injection.flagged:
                await self.bus.emit(
                    event_type="governance.flag",
                    session_id=lane.session_id,
                    lane_id=lane.id,
                    priority="blocking" if injection.blocking else "informative",
                    summary=injection.summary,
                    payload=injection.detail,
                )
                if injection.blocking:
                    return None

            # --- items 183/185/188: authority check on delegated work -----
            authority_ok = await self._authorize_inbound(lane, message)
            if not authority_ok:
                return None

            # --- item 184: cross-boundary audit ---------------------------
            boundary = detect_cross_boundary_message(
                sender_owner="",
                recipient_owner=lane.owner,
                sender_harness=message.sender_harness,
                recipient_harness=lane.harness,
            )
            msg_boundary = str(message.trust_boundary)
            if msg_boundary not in {"intra_repo", "intra_lane"} or str(boundary) not in {
                "intra_repo",
                "intra_lane",
            }:
                strict_boundary = (
                    TrustBoundary(msg_boundary)
                    if msg_boundary not in {"intra_repo", "intra_lane"}
                    else boundary
                )
                async with self.database.session() as db_session:
                    await AuditLog(db_session).record(
                        AuditRecord(
                            session_id=lane.session_id,
                            lane_id=lane.id,
                            message_id=message.id,
                            event="message.cross_boundary",
                            severity=AuditSeverity.NOTICE,
                            trust_boundary=strict_boundary,
                            strict=True,
                            summary=(
                                f"cross-boundary message from {message.sender_lane or 'external'} "
                                f"to {lane.name}"
                            ),
                            detail={
                                "intent": str(message.intent),
                                "sender_harness": message.sender_harness,
                                "recipient_harness": lane.harness,
                            },
                            actor_lane=message.sender_lane,
                            affected_lanes=[lane.id],
                            allowed=True,
                        )
                    )

            lane.messages_received += 1
            # --- items 35/52: live A2A task lifecycle ---------------------
            task: A2ATask | None = None
            if message.task_id:
                task = await self.fetch_task(message.task_id)
            if task is None:
                authorized_by = (
                    message.sender_human
                    or str(getattr(self.config.settings, "governance_human_id", "") or "")
                    or lane.owner
                    or self.human_id
                    or "human"
                )
                task = await self.lifecycle.submit(
                    session_id=lane.session_id,
                    thread_id=message.thread_id or lane.session_id,
                    requester_lane=message.sender_lane or "external",
                    assignee_lane=lane.id,
                    title=message.subject or "A2A message",
                    instruction=message.body,
                    authorized_by=authorized_by,
                    delegation_id=message.delegation_id,
                    trust_boundary=TrustBoundary(msg_boundary),
                    input_payload=dict(message.payload),
                )
                await self.lifecycle.start(task, note="inbound A2A message")
                message.task_id = task.id
            elif task.state == TaskState.INPUT_REQUIRED and (
                message.reply_to == task.pending_message_id or message.task_id == task.id
            ):
                await self.lifecycle.resume(task, note="reply received")
                if message.requires_reply:
                    await self.lifecycle.request_input(
                        task, message=message, reason=message.subject
                    )

            if message.requires_reply and task.state == TaskState.WORKING:
                await self.lifecycle.request_input(task, message=message, reason=message.subject)

            await self.bus.emit(
                event_type="bus.message.received",
                session_id=lane.session_id,
                thread_id=message.thread_id or lane.session_id,
                lane_id=lane.id,
                task_id=task.id,
                task_state=str(task.state),
                summary=f"received {message.intent} from {message.sender_lane}",
                payload=message.model_dump(mode="json"),
                content_hash=message.content_hash,
            )

            from openburrow.governance import detect_impersonation

            detection = detect_impersonation(
                claimed_lane=message.sender_lane,
                actual_lane=message.sender_lane,
                claimed_harness=message.sender_harness,
            )
            if detection.flagged:
                await self.bus.emit(
                    event_type="governance.flag",
                    session_id=lane.session_id,
                    lane_id=lane.id,
                    summary=detection.summary,
                    payload=detection.detail,
                )

            # --- items 107/140: brain-worthy / lesson-worthy tags --------
            if message.brain_worthy:
                await self._promote_tagged_message(message, lesson=False)
            if message.lesson_worthy:
                await self._promote_tagged_message(message, lesson=True)

            self.record_lane_input(lane, message.body)
            try:
                with span(
                    "adapter.inject", **{"lane.name": lane.name, "a2a.intent": str(message.intent)}
                ):
                    await adapter.inject_message(message, task)
            except TypeError:
                try:
                    await adapter.inject_message(message)
                except Exception as exc:
                    log.warning("lane.inject_failed", lane_id=lane.id, error=str(exc))
            except Exception as exc:
                log.warning("lane.inject_failed", lane_id=lane.id, error=str(exc))
            return task

    async def deliver_remote_chat(
        self, payload: dict[str, Any], event: dict[str, Any]
    ) -> list[str]:
        """Deliver a relayed room message to local agents.

        Directly addressed local agents (identity, lane name, or explicit
        recipient) go through the normal ``_on_inbound`` pipeline so governance,
        rate limits, task lifecycle and injection are the same as a local
        message. Broadcasts (``@all`` or a human's unaddressed message) are
        context only: they land in the lane's worktree context file and never
        wake an agent on their own, which keeps a room of many agents from
        reply-looping. Remote senders never count as approval; their message
        carries ``CROSS_HUMAN`` and their own identity, not a local human.
        """
        from openburrow.adapters.room import addressed as addressed_lanes, is_everyone, mentions_in

        if not isinstance(payload, dict):
            return []
        sender = payload.get("sender") if isinstance(payload.get("sender"), dict) else {}
        sender_identity = str(
            (sender or {}).get("identity") or payload.get("sender_identity") or ""
        ).strip()
        sender_name = str(
            (sender or {}).get("name")
            or (payload.get("payload") or {}).get("openburrow:sender_name")
            or sender_identity
            or "remote"
        )
        sender_harness = str((sender or {}).get("harness") or payload.get("sender_harness") or "")
        sender_human = bool((sender or {}).get("human")) or bool(payload.get("sender_human"))
        body = str(payload.get("body") or "")
        if not body:
            return []
        recipients = [str(r) for r in (payload.get("recipients") or []) if str(r).strip()]
        mentions = mentions_in(body)
        wanted = [str(r).lower().lstrip("@") for r in recipients] + [m.lower() for m in mentions]
        broadcast = any(is_everyone(key) for key in wanted) or (not wanted and sender_human)
        direct = [key for key in wanted if not is_everyone(key)]
        try:
            intent = Performative(str(payload.get("intent") or Performative.INFORM))
        except ValueError:
            intent = Performative.INFORM
        # Plan the recipients first, persist the room event, then wake lanes
        # (AGENTS rule 1). Waking first was a race: the lane's input spy fired
        # before the relayed chat.message reached the session log, so the
        # dashboard could miss a message an agent had already acted on.
        plan: list[tuple[Any, BusMessage, bool]] = []
        lanes_now = self.running_lanes()
        reached = {id(r) for r in addressed_lanes(lanes_now, direct, lambda r: r.lane)}
        for running in lanes_now:
            lane = running.lane
            addressed = id(running) in reached
            if not addressed and not broadcast:
                continue
            message = BusMessage(
                session_id=lane.session_id,
                thread_id=lane.session_id,
                sender_lane=sender_identity,
                sender_harness=sender_harness,
                recipients=[lane.id],
                subject=str(payload.get("subject") or ""),
                body=body,
                intent=intent,
                trust_boundary=TrustBoundary.CROSS_HUMAN,
                broadcast=False,
                payload={
                    **dict(payload.get("payload") or {}),
                    "openburrow:sender_name": sender_name,
                    "openburrow:sender_identity": sender_identity,
                    "openburrow:relay_room": str(payload.get("room") or ""),
                    "openburrow:remote": True,
                    "openburrow:context_only": not addressed,
                },
            )
            plan.append((running, message, addressed))
        origin_repo = str(payload.get("origin_repo") or "")
        origin_seq = payload.get("origin_seq") or 0
        chat_payload = {
            **payload,
            "relayed": True,
            "origin_repo": origin_repo,
            "origin_seq": origin_seq,
            "delivered_to": [r.lane.name for r, _, addressed in plan if addressed],
        }
        # Every local session sees the remote message in its room stream, even
        # when nobody local was addressed (it is still part of the room).
        local_sessions = sorted(
            {r.lane.session_id for r in self.running_lanes() if r.lane.session_id}
        )
        for session_id in local_sessions:
            try:
                await self.bus.emit(
                    event_type="chat.message",
                    session_id=session_id,
                    thread_id=str(payload.get("thread_id") or session_id),
                    lane_id="",
                    trust_boundary="cross_human",
                    summary=str(event.get("summary") or f"{sender_name}: {body[:400]}"),
                    payload=chat_payload,
                )
            except Exception as exc:
                log.warning("chat.remote_emit_failed", session_id=session_id, error=str(exc))
        delivered: list[str] = []
        for running, message, addressed in plan:
            lane = running.lane
            if addressed:
                try:
                    task = await self._on_inbound(lane, running.adapter, message)
                except Exception as exc:
                    log.warning("chat.remote_deliver_failed", lane_id=lane.id, error=str(exc))
                    continue
                if task is not None:
                    delivered.append(lane.name)
            else:
                try:
                    rendered = running.adapter.render_injection(message)
                    running.adapter.drop_context_file(message, rendered)
                except Exception as exc:
                    log.warning("chat.remote_context_failed", lane_id=lane.id, error=str(exc))
        await self.bus.emit(
            event_type="chat.remote_delivered",
            session_id="",
            summary=(
                f"remote message from {sender_name} delivered to "
                f"{', '.join(delivered) if delivered else 'no local agent (context only)'}"
            ),
            payload={
                "sender_identity": sender_identity,
                "delivered_to": delivered,
                "broadcast": broadcast,
                "origin_repo": str((event.get("payload") or {}).get("origin_repo") or ""),
                "origin_seq": (event.get("payload") or {}).get("origin_seq") or 0,
            },
        )
        return delivered

    async def _authorize_inbound(self, lane: Lane, message: BusMessage) -> bool:
        """Enforce the delegation ledger on an inbound delegated message."""
        delegation_id = message.delegation_id
        task: A2ATask | None = None
        if message.task_id:
            task = await self.fetch_task(message.task_id)
        if task is not None and not delegation_id:
            delegation_id = task.delegation_id
        if not delegation_id:
            return True
        capability = str(message.payload.get("capability") or "inform:*")
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            audit = AuditLog(db_session)
            ledger = DelegationLedger(
                repo,
                audit,
                self.config.settings,
                human_id=self.human_id,
                max_depth=self.config.governance.max_delegation_depth,
                allow_redelegation=self.config.governance.allow_redelegation,
                authority_inheritance=self.config.governance.authority_inheritance,
            )
            allowed = await ledger.check_action(
                session_id=lane.session_id,
                delegation_id=delegation_id,
                lane_id=lane.id,
                capability=capability,
                action=f"message:{message.subject or message.intent}",
            )
        if not allowed:
            await self.bus.emit(
                event_type="governance.flag",
                session_id=lane.session_id,
                lane_id=lane.id,
                priority="blocking",
                summary=(
                    f"refused delegated message to {lane.name}: capability {capability!r} "
                    f"is outside delegation {delegation_id}"
                ),
                payload={
                    "delegation_id": delegation_id,
                    "capability": capability,
                    "message_id": message.id,
                    "kind": "delegation_refused",
                },
            )
        return allowed

    async def _promote_tagged_message(self, message: BusMessage, *, lesson: bool) -> None:
        """Promote a tagged A2A message to the Brain or the lesson store."""
        from openburrow.brain import BrainStore, Candidate, LessonStore
        from openburrow.governance import detect_poisoned_lesson

        if lesson:
            from openburrow.core.models import Lesson

            detection = detect_poisoned_lesson(Lesson(title="inbound", body=message.body))
            if detection.flagged:
                await self.bus.emit(
                    event_type="lesson.promotion_refused",
                    session_id=message.session_id,
                    summary=f"lesson refused: {detection.summary}",
                    payload=detection.detail,
                )
                return
        candidate = Candidate(
            title=(message.subject or message.body[:80] or "message").strip(),
            body=message.body,
            anchor_path=str(message.payload.get("anchor_path") or ""),
            anchor_commit=str(message.payload.get("anchor_commit") or ""),
            source_lane=message.sender_lane,
            source_harness=message.sender_harness,
            source_message_id=message.id,
            promoted_by="harness-tagged",
        )
        from openburrow.brain import LessonCandidate

        lesson_candidate = LessonCandidate(
            title=(message.subject or message.body[:80] or "lesson").strip(),
            body=message.body,
            source_lane=message.sender_lane,
            source_harness=message.sender_harness,
            source_message_id=message.id,
            promoted_by="harness-tagged",
        )
        try:
            if lesson:
                kid = (
                    "org"
                    if str(getattr(getattr(self.config, "brain", None), "scope", "repo")) == "org"
                    else repo_id_for(self.config.paths.repo_root)
                )
                store = LessonStore(self.database, repo_id=kid)
                lesson_obj = await store.promote(lesson_candidate, session_id=message.session_id)
                await self.bus.emit(
                    event_type="lesson.promoted",
                    session_id=message.session_id,
                    summary=f"lesson: {lesson_obj.title}",
                    payload=lesson_obj.model_dump(mode="json"),
                )
            else:
                kid = (
                    "org"
                    if str(getattr(getattr(self.config, "brain", None), "scope", "repo")) == "org"
                    else repo_id_for(self.config.paths.repo_root)
                )
                store_b = BrainStore(self.database, repo_id=kid)
                result = await store_b.promote(candidate)
                await self.bus.emit(
                    event_type="brain.entry_promoted",
                    session_id=message.session_id,
                    summary=f"Brain entry: {result.entry.title}",
                    payload=result.entry.model_dump(mode="json"),
                )
        except Exception as exc:
            log.warning("knowledge.auto_promote_failed", lesson=lesson, error=str(exc))

    async def fetch_task(self, task_id: str) -> A2ATask | None:
        async with self.database.session() as db_session:
            return await Repository(db_session).get(A2ATask, task_id)

    async def cancel_task(self, task_id: str, reason: str) -> A2ATask | None:
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            task = await repo.get(A2ATask, task_id)
            if task is None:
                return None
            await self.lifecycle.cancel(task, reason=reason)
            return task

    async def _on_file_change(self, lane: Lane, change: FileChange) -> None:
        """Translate a debounced file-change batch into a bus event.

        Item 46: changes to files another lane has claimed or touched raise a
        high-urgency interrupt to those lanes instead of sitting quietly in the
        log as a passive warning.
        """
        changed = [str(p) for p in change.all_paths()]
        await self.bus.emit(
            event_type="files.changed",
            session_id=lane.session_id,
            thread_id=lane.session_id,
            lane_id=lane.id,
            summary=f"{lane.name} changed {change.summary()}",
            payload=change.to_payload(),
        )
        if not changed:
            return
        for other in self.running_lanes(lane.session_id):
            if other.lane.id == lane.id:
                continue
            interest = list(other.lane.metadata.get("claims") or []) + [
                str(c) for c in (other.lane.metadata.get("tool_calls") or [])
            ]
            near: list[str] = []
            for path in changed:
                for item in interest:
                    if not item:
                        continue
                    prefix = item.rstrip("*").rstrip("/")
                    if path == item or (prefix and path.startswith(prefix)):
                        near.append(path)
                        break
                    if path and item.startswith(path.rsplit("/", 1)[0]):
                        near.append(path)
                        break
            if not near:
                continue
            message = BusMessage(
                session_id=lane.session_id,
                thread_id=other.lane.session_id,
                sender_lane=lane.id,
                sender_harness=lane.harness,
                recipients=[other.lane.id],
                subject=f"files changed near your work: {', '.join(near[:3])}",
                body=(
                    f"Lane {lane.name} changed {', '.join(near[:5])} which overlaps your "
                    "claims/tool activity. Re-check before writing."
                ),
                intent=Performative.INFORM,
                urgency=Urgency.HIGH,
                priority=MessagePriority.BLOCKING,
                payload={"paths": near, "changed_by": lane.id},
            )
            await self.bus.emit(
                event_type="lane.interrupt",
                session_id=other.lane.session_id,
                lane_id=other.lane.id,
                priority="blocking",
                summary=message.subject,
                payload=message.model_dump(mode="json"),
            )
            with contextlib.suppress(Exception):
                await other.adapter.inject_message(message)

    # --- persistence -------------------------------------------------------
    async def _persist_session(self, session: Session) -> None:
        async with self.database.session() as db_session:
            await Repository(db_session).save(session)

    async def _persist_lane(self, lane: Lane) -> None:
        async with self.database.session() as db_session:
            await Repository(db_session).save(lane)

    async def _record_heartbeat(self, lane: Lane) -> None:
        """Persist one lane's heartbeat as a single-column update.

        Not ``_persist_lane``: this runs every supervision tick for every running
        lane, and rewriting the whole row on that cadence is how a supervision
        pass clobbers a field another coroutine just wrote. The repository method
        touches only ``last_heartbeat``.
        """
        async with self.database.session() as db_session:
            await Repository(db_session).record_heartbeat(lane.id, when=lane.last_heartbeat)

    # --- status ------------------------------------------------------------
    def status(self) -> dict:
        return {
            "sessions": len(self._sessions),
            "lanes": len(self._running),
            "watchers": self._watchers.count,
            "subscribers": self.bus.subscriber_count,
            "lane_detail": [
                {
                    "lane_id": r.lane.id,
                    "name": r.lane.name,
                    "harness": r.lane.harness,
                    "status": str(r.lane.status),
                    "a2a": r.lane.a2a_endpoint,
                    "pid": r.lane.pid,
                }
                for r in self._running.values()
            ],
        }


def _default_scope(role: str) -> list[str]:
    """Starting authority scope for a lane, by role."""
    mapping = {
        # A blank peer can do what an implementer could; narrowing is opt-in by role.
        "peer": ["read:*", "write:*", "exec:test"],
        "implementer": ["read:*", "write:*", "exec:test"],
        "reviewer": ["read:*", "inform:*", "propose:*"],
        "coordinator": ["read:*", "delegate:*"],
        "observer": ["read:*"],
    }
    return mapping.get(str(role), ["read:*"])


__all__ = ["HEARTBEAT_INTERVAL_S", "RunningLane", "SessionManager"]
