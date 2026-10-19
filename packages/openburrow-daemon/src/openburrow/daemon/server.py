"""The burrow daemon.

A single long-running asyncio process per machine (or per repo, when
``DAEMON_MULTI_REPO`` is off) that owns every piece of live state:

* the SQLite database and the append-only bus log
* the running lanes and their harness processes
* the per-lane A2A servers
* the file watchers
* the control-plane socket the CLI talks to

Why a daemon at all, rather than spawning everything per command? Because lanes
are *long-lived*: a harness mid-task cannot survive the CLI process exiting, and
a bus that only exists while a command runs cannot deliver an asynchronous
message between two lanes. The daemon is what makes "agents talking to each
other" possible at all rather than "agents taking turns inside one command".

Shutdown is graceful and bounded: stop accepting, drain in-flight tasks, flush
the bus log, then exit. A daemon that is killed mid-write is recoverable — that
is what the append-only log and checkpoints are for — but not being killed is
better.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
import sys
import time
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

from openburrow.adapters import AdapterRegistry, build_registry
from openburrow.core.config.load import ResolvedConfig, load_config
from openburrow.core.db.engine import Database, init_database
from openburrow.core.db.repository import BusEventLog, Repository
from openburrow.core.errors import (
    BusError,
    ConfigError,
    DaemonAlreadyRunningError,
    SessionNotFoundError,
)
from openburrow.core.logging import configure_logging, get_logger
from openburrow.core.models import (
    A2ATask,
    BusMessage,
    Checkpoint,
    Performative,
    SessionStatus,
    now,
)
from openburrow.core.paths import BurrowPaths, is_windows, repo_id_for
from openburrow.core.version import __version__
from openburrow.daemon.bus import EventBus
from openburrow.daemon.chaos import ChaosEngine
from openburrow.daemon.crdt import CrdtProjector
from openburrow.daemon.ipc import AnyHandler, IpcServer, socket_is_live
from openburrow.daemon.notify import Notifier
from openburrow.daemon.observability import setup_observability, shutdown_observability
from openburrow.daemon.recovery import RecoveryManager
from openburrow.daemon.relay_client import RelayClient
from openburrow.daemon.resources import ResourceGovernor
from openburrow.daemon.sessions import SessionManager
from openburrow.radar import Radar

log = get_logger(__name__)

PID_STALE_GRACE_S = 3.0


def _dead_lane_reason(running: Any) -> str:
    """Why a lane's harness is gone, from what the harness itself said last."""
    from openburrow.governance import scrub_secrets

    adapter = running.adapter
    tail = getattr(adapter, "stderr_tail", None) or []
    code = adapter.returncode
    parts = [f"harness exited with code {code}" if code is not None else "harness is not running"]
    if tail:
        parts.append(scrub_secrets(tail[-1])[:300])
    return ": ".join(parts)


def _lane_view(lane: Any) -> dict[str, Any]:
    """Lane JSON for the web dashboard and IPC clients (item 221).

    Claims live in ``lane.metadata["claims"]`` in the model, and the worktree
    path is ``worktree_path``; the dashboard's Lane shape reads ``claims`` and
    ``worktree`` at the top level. Without this projection the session page
    crashed in LaneCard on ``lane.claims.length``, which is exactly the browser
    path item 221 exists to exercise.
    """
    data = lane.model_dump(mode="json")
    data["claims"] = list(lane.metadata.get("claims") or [])
    data["worktree"] = lane.worktree_path
    return data


class Daemon:
    """The long-running burrow process."""

    def __init__(
        self,
        config: ResolvedConfig,
        *,
        allow_multiple_repos: bool = True,
        peer: bool = False,
    ) -> None:
        self.config = config
        self._peer = peer
        #: Additional repo daemons served by this same process (item 68).
        self.peer_daemons: dict[str, Daemon] = {}
        self.resources: ResourceGovernor | None = None
        self._resource_task: asyncio.Task[None] | None = None
        #: Item 240/ADR 0007: live BrainDoc projections when ``crdt_enabled``.
        self.crdt: CrdtProjector | None = None
        self._crdt_sub: Any = None
        self._crdt_task: asyncio.Task[None] | None = None
        self.paths: BurrowPaths = config.paths
        self.settings = config.settings
        #: Stable origin id for relay events and chat identities on this machine.
        self.origin_repo = repo_id_for(config.paths.repo_root)
        #: Last presence payload per remote origin: {origin: {payload, seen_at}}.
        self.remote_presence: dict[str, dict[str, Any]] = {}
        self.allow_multiple_repos = allow_multiple_repos

        self.database: Database | None = None
        self.bus: EventBus | None = None
        self.registry: AdapterRegistry | None = None
        self.sessions: SessionManager | None = None
        self.ipc: IpcServer | None = None

        #: The Merge Radar's live state, built on first use by the request
        #: surface. Held on the daemon because its value is memory *across*
        #: requests — which pairs it has already announced, and how often the
        #: judge returned a usable verdict.
        self.radar: Radar | None = None

        #: Stage 12 durable recovery. Built after the session manager in
        #: start() (it needs the manager to respawn lanes) and exposed on the
        #: daemon for the same reason the Radar is: the CLI and the tests want
        #: the request surface without opening a lane.
        self.recovery: RecoveryManager | None = None

        self._started_at = now()
        self._stopping = asyncio.Event()
        self._tasks: set[asyncio.Task[Any]] = set()
        #: The in-flight shutdown task, if one was started. Held as a strong
        #: reference for the reason given in ``_h_stop``. Deliberately not part
        #: of ``_tasks``: ``stop()`` cancels everything in that set, so a shutdown
        #: task stored there would cancel itself on its first await.
        self._shutdown_task: asyncio.Task[Any] | None = None
        self._requests_served = 0

    # --- lifecycle ---------------------------------------------------------
    async def start(self) -> None:
        """Bring the daemon up: paths, db, bus, registry, sessions, IPC."""
        configure_logging(
            level=self.settings.log_level,
            fmt=self.settings.log_format,
            log_file=self.settings.log_file or str(self.paths.logs_dir / "daemon.log"),
        )
        self.paths.ensure()
        if self._peer:
            if not is_windows() and self.paths.socket_path.exists():
                self.paths.socket_path.unlink(missing_ok=True)
        else:
            self._guard_already_running()
            self._write_pidfile()

        # --- observability (Stage 16, items 212-213) -----------------------
        # Before anything else so spans opened during startup are attributed to
        # this daemon. Both exporters fail closed to no-ops; a dead collector
        # must never take the session supervisor down with it.
        self.observability = setup_observability(self.settings)

        log.info(
            "daemon.starting",
            version=__version__,
            repo=str(self.paths.repo_root),
            pid=os.getpid(),
            env=self.settings.env,
        )

        # --- database -----------------------------------------------------
        # OPENBURROW_STATE_DIR can point outside runtime_dir; create it here so
        # the daemon starts instead of SQLite failing with "unable to open".
        self.paths.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.database = await init_database(
            self.config.db_url,
            echo=self.settings.db_echo,
        )
        health = await self.database.healthcheck()
        if not health.get("ok"):
            raise ConfigError(
                f"database is not usable: {health.get('error')}",
                hint="Check OPENBURROW_DB_URL and that the directory is writable.",
                context={"url": self.config.db_url},
            )

        # --- bus ----------------------------------------------------------
        # The session factory is captured now rather than read from
        # `self.database` on each call. The lambda runs later, and nothing stops
        # shutdown from clearing that attribute in between — mypy refuses to
        # narrow through the closure, and it is right not to. Binding the
        # factory here makes the bus keep working for the object it was built
        # for instead of depending on an attribute that can move underneath it.
        session_factory = self.database.session_factory
        self.bus = EventBus(lambda: BusEventLog(session_factory()))

        # --- adapters -----------------------------------------------------
        self.registry = build_registry(self.settings)

        # --- sessions -----------------------------------------------------
        self.sessions = SessionManager(
            self.config,
            self.database,
            self.bus,
            self.registry,
            human_id=self.settings.governance_human_id,
            human_email=self.settings.governance_human_email,
        )
        await self.sessions.start()
        self.resources = ResourceGovernor(self.settings)
        if self.resources.enabled and self.bus is not None:
            self._resource_task = asyncio.create_task(self._resource_loop())

        # --- CRDT projection (item 240/ADR 0007) ---------------------------
        # `crdt_enabled` has a real consumer now: a bus subscription keeps one
        # BrainDoc per session in sync so `brain.doc` can hand the web frontend
        # a live Yjs update without trusting the CRDT as a record.
        if self.settings.crdt_enabled and self.bus is not None:
            scope = str(getattr(getattr(self.config, "brain", None), "scope", "repo"))
            crdt_repo = "org" if scope == "org" else repo_id_for(self.paths.repo_root)
            self.crdt = CrdtProjector(self.database, repo_id=crdt_repo)
            self._crdt_sub = self.bus.subscribe(event_types=None)
            self._crdt_task = asyncio.create_task(self._crdt_loop())
            self._tasks.add(self._crdt_task)
            self._crdt_task.add_done_callback(self._tasks.discard)

        # --- recovery (Stage 12) -----------------------------------------
        # Built after sessions.start() because the manager wires its own
        # recovery reference; the daemon-level handle is the same object, kept
        # for the handlers and `daemon.health`.
        self.recovery = self.sessions.recovery

        # --- notifications (Stage 17) -------------------------------------
        # A bus subscriber, so every qualifying event reaches the configured
        # channels — desktop, webhooks, hooks — without any emitter having to
        # know the notifier exists. Detection (this subscription) stays separate
        # from enforcement (the policies that raise), per ADR 0009.
        self.notifier: Notifier | None = None
        self._notify_sub = None
        self._notify_task: asyncio.Task[None] | None = None

        # --- relay client (Stage 4, items 62-65) ---------------------------
        # Owns the outbound queue and the reconnect loop. The bus subscription
        # is wired in start() alongside the notifier's, and `attach()` gives it
        # the local re-emit path so relayed facts land on this bus with the
        # `relay` trust boundary rather than impersonating local ones.
        self.relay: RelayClient | None = (
            RelayClient(
                self.config.settings,
                room=self.config.settings.relay_workspace,
                origin_repo=self.origin_repo,
            )
            if self.config.settings.relay_enabled
            else None
        )
        self._relay_sub = None

        #: Stage 20 chaos engine. Attached only when chaos_enabled is set (and
        #: production startup refuses that combination); advisory by design —
        #: the injection points decide, this engine only plans and records.
        self.chaos: ChaosEngine | None = (
            ChaosEngine(self.config.settings) if self.config.settings.chaos_enabled else None
        )

        # --- control plane ------------------------------------------------
        self.ipc = IpcServer(self.paths)
        self._register_handlers()
        endpoint = await self.ipc.start()

        if not self._peer:
            self._install_signal_handlers()

        # --- chaos (Stage 20) ---------------------------------------------
        # Announced on the bus so a chaos run is always on the record — a fault
        # injector nobody was told about is indistinguishable from a bug.
        if self.chaos is not None:
            self.sessions._chaos_engine = self.chaos
            await self.bus.emit(
                event_type="chaos.armed",
                summary="chaos engine armed — fault injection is active",
                payload={
                    "scenario": self.chaos.run_scripted_scenario(),
                    "seed": self.config.settings.chaos_seed,
                },
            )

        # --- notifier subscription ----------------------------------------
        if self.config.settings.notify_enabled:
            self.notifier = Notifier(self.config.settings)
            self._notify_sub = self.bus.subscribe(event_types=None)
            self._notify_task = asyncio.create_task(self._notify_loop())

        # --- relay client (items 62-65) ------------------------------------
        if self.relay is not None and self.bus is not None:
            self._relay_sub = self.bus.subscribe(event_types=None)
            self.relay.attach(self._relay_reemit)
            self.relay.start()
            # Kept on the task set: an unreferenced feeder loop can be
            # garbage-collected mid-flight, silently cutting the relay off.
            self._tasks.add(asyncio.create_task(self._relay_loop()))
            self._tasks.add(asyncio.create_task(self._presence_loop()))

        if not self._peer and getattr(self.settings, "daemon_multi_repo", True):
            await self._start_peer_repos()
        log.info(
            "daemon.ready",
            endpoint=endpoint,
            adapters=list(self.registry.names()),
            a2a_enabled=self.config.bus.enabled,
            governance=self.config.governance.enabled,
        )
        await self.bus.emit(
            event_type="daemon.started",
            summary=f"daemon {__version__} ready",
            payload={"pid": os.getpid(), "version": __version__, "repo": str(self.paths.repo_root)},
        )

    async def _notify_loop(self) -> None:
        """Deliver bus events to the notifier until shutdown.

        A cancellation here is normal shutdown, so it exits quietly; anything
        else is logged with its error, because a notifier that dies on one
        malformed event must not take the daemon's event loop with it.
        """
        assert self.notifier is not None and self._notify_sub is not None
        assert self.bus is not None  # the loop only runs after start() wired the bus
        try:
            async for event in self.bus.listen(self._notify_sub, idle_timeout=None):
                try:
                    await self.notifier.handle_event(event)
                except Exception as exc:
                    log.warning("notify.event_failed", error=str(exc))
        except asyncio.CancelledError:
            return
        except Exception as exc:
            log.error("notify.loop_failed", error=str(exc))

    async def _crdt_loop(self) -> None:
        """Refresh live BrainDoc projections from bus events (item 240/ADR 0007)."""
        assert self.crdt is not None and self._crdt_sub is not None and self.bus is not None
        try:
            async for event in self.bus.listen(self._crdt_sub, idle_timeout=None):
                try:
                    await self.crdt.apply_event(event)
                except Exception as exc:
                    log.warning("brain.crdt.event_failed", error=str(exc))
        except asyncio.CancelledError:
            return
        except Exception as exc:
            log.error("brain.crdt.loop_failed", error=str(exc))

    async def _relay_loop(self) -> None:
        """Feed bus events to the relay client's outbound queue until shutdown."""
        assert self.relay is not None and self._relay_sub is not None
        assert self.bus is not None
        try:
            async for event in self.bus.listen(self._relay_sub, idle_timeout=None):
                # A relayed fact is not local truth: publishing it back made two
                # daemons ping-pong every event forever, each hop stamping its
                # own origin id and re-waking the peer's chat pipeline.
                if isinstance(event.get("payload"), dict) and event["payload"].get("relayed"):
                    continue
                self.relay.offer(event)
        except asyncio.CancelledError:
            return
        except Exception as exc:
            log.error("relay.loop_failed", error=str(exc))

    def _presence_payload(self) -> dict[str, Any]:
        assert self.sessions is not None
        owner = (
            str(self.settings.relay_owner or "").strip()
            or str(self.settings.governance_human_id or "").strip()
            or self.paths.repo_root.name
        )
        agents: list[dict[str, Any]] = []
        from openburrow.adapters.room import lane_identity

        for running in self.sessions.running_lanes():
            lane = running.lane
            agents.append(
                {
                    "identity": lane_identity(lane),
                    "name": lane.name,
                    "harness": lane.harness,
                    "role": str(lane.role),
                    "status": str(lane.status),
                    "owner": lane.owner,
                    "quiet": bool(lane.metadata.get("chat_quiet")),
                    "session_id": lane.session_id,
                    "lane_id": lane.id,
                }
            )
        return {
            "room": self.settings.relay_workspace,
            "owner": owner,
            "machine": self.paths.repo_root.name,
            "origin_repo": self.origin_repo,
            "agents": agents,
        }

    async def _presence_loop(self) -> None:
        """Publish local room presence so other machines can list peers.

        Polls the roster every half second and publishes as soon as it changes,
        plus a 15s heartbeat so an idle machine's presence ages out honestly on
        the peers that hold it. The old fixed 15s tick meant a lane started one
        second after daemon boot stayed invisible to the room for a quarter
        minute, which made the room feel broken on the other machines.
        """
        assert self.bus is not None and self.relay is not None
        last_payload: dict[str, Any] | None = None
        last_sent = 0.0
        try:
            while not self._stopping.is_set():
                if not self.relay.connected:
                    await asyncio.sleep(0.25)
                    continue
                payload = self._presence_payload()
                now = time.monotonic()
                if payload != last_payload or now - last_sent >= 15.0:
                    with contextlib.suppress(Exception):
                        await self.bus.emit(
                            event_type="chat.presence",
                            summary=f"presence: {len(payload['agents'])} local agent(s)",
                            payload=payload,
                        )
                    last_payload = payload
                    last_sent = now
                await asyncio.sleep(0.25)
        except asyncio.CancelledError:
            return

    async def _relay_reemit(self, event: dict) -> None:
        """Re-emit a relayed event onto the local bus (durable, then fan-out).

        Remote chat messages addressed to a local lane are also handed to that
        lane through the same inbound pipeline as a local message; presence
        events update the peer cache instead of flooding the local bus. Chat
        messages are emitted under each local session id so the room view sees
        remote chatter in the same event stream as local chatter.
        """
        assert self.bus is not None
        raw_payload = event.get("payload")
        payload: dict[str, Any] = raw_payload if isinstance(raw_payload, dict) else {}
        remote_origin = str(payload.get("origin_repo") or "").strip()
        if remote_origin and remote_origin == self.origin_repo:
            return
        event_type = str(event.get("event_type") or "")
        if event_type == "chat.presence":
            if remote_origin:
                self.remote_presence[remote_origin] = {
                    "payload": payload,
                    "seen_at": time.monotonic(),
                }
            return
        if event_type == "chat.message" and self.sessions is not None:
            # The manager persists the room event on each local session stream
            # before waking lanes; emitting a second copy here doubled every
            # relayed line in the dashboard.
            await self.sessions.deliver_remote_chat(payload, event)
            return
        with contextlib.suppress(Exception):
            allowed = {
                "event_type",
                "session_id",
                "thread_id",
                "lane_id",
                "task_id",
                "task_state",
                "priority",
                "trust_boundary",
                "summary",
                "payload",
                "correlation_id",
            }
            await self.bus.emit(**{k: v for k, v in event.items() if k in allowed})

    async def serve_forever(self) -> None:
        """Block until a shutdown signal arrives."""
        await self._stopping.wait()

    async def _resource_loop(self) -> None:
        """Item 66: sample own CPU/memory and brake lane admissions."""
        assert self.resources is not None and self.sessions is not None
        interval = float(getattr(self.settings, "daemon_resource_interval_s", 5.0) or 5.0)
        try:
            while True:
                reading, changed = self.resources.evaluate()
                if changed:
                    if reading.pressure:
                        reasons = []
                        if reading.over_cpu:
                            reasons.append(
                                f"cpu {reading.cpu_pct:.0f}% > {self.resources.max_cpu_pct:.0f}%"
                            )
                        if reading.over_mem:
                            reasons.append(
                                f"mem {reading.mem_mb:.0f}MB > {self.resources.max_mem_mb:.0f}MB"
                            )
                        reason = ", ".join(reasons) or "resource cap exceeded"
                        self.sessions.set_admission_paused(True, reason=reason)
                        if self.bus is not None:
                            await self.bus.emit(
                                event_type="daemon.resource_pressure",
                                priority="high",
                                summary=f"daemon over resource cap: {reason}",
                                payload=self.resources.status(),
                            )
                    else:
                        self.sessions.set_admission_paused(False)
                        if self.bus is not None:
                            await self.bus.emit(
                                event_type="daemon.resource_normal",
                                summary="daemon resource pressure cleared",
                                payload=self.resources.status(),
                            )
                await asyncio.sleep(interval)
        except asyncio.CancelledError:
            return
        except Exception as exc:
            log.error("daemon.resource_loop_failed", error=str(exc))

    async def _start_peer_repos(self) -> None:
        """Item 68: start daemons for every registered repo in this process."""
        from openburrow.core.paths import registered_repos

        own = str(self.paths.repo_root)
        for repo in registered_repos(global_dir=self.paths.global_dir):
            if str(repo) == own or not repo.exists():
                continue
            if not any((repo / name).exists() for name in ("openburrow.yaml", "openburrow.yml")):
                continue
            try:
                peer_config = load_config(repo)
                peer = Daemon(peer_config, peer=True)
                await peer.start()
                self.peer_daemons[str(repo)] = peer
                log.info("daemon.peer_started", repo=str(repo), endpoint=peer.paths.ipc_endpoint)
            except Exception as exc:
                log.warning("daemon.peer_failed", repo=str(repo), error=str(exc))

    async def stop(self, *, reason: str = "requested") -> None:  # noqa: PLR0912
        """Graceful shutdown: drain, flush, clean up.

        The order matters. Lanes stop first so no new writes arrive, then the
        bus flushes, then the IPC socket closes so clients get a clean
        connection-refused rather than a half-dead socket, and only then does the
        database close.
        """
        if self._stopping.is_set():
            return
        self._stopping.set()
        for peer in list(self.peer_daemons.values()):
            with contextlib.suppress(Exception):
                await peer.stop(reason=f"peer of {self.paths.repo_root}: {reason}")
        self.peer_daemons.clear()

        grace = self.settings.daemon_shutdown_grace_s
        log.info("daemon.stopping", reason=reason, grace_s=grace)

        try:
            if self.sessions is not None:
                await asyncio.wait_for(self.sessions.stop(), timeout=grace)
        except TimeoutError:
            log.warning("daemon.session_drain_timeout", grace_s=grace)
        except Exception as exc:
            log.error("daemon.session_stop_failed", error=str(exc))

        for task in list(self._tasks):
            task.cancel()

        if self._notify_task is not None:
            self._notify_task.cancel()
            self._notify_task = None
        if self._resource_task is not None:
            self._resource_task.cancel()
            self._resource_task = None
        if self._crdt_task is not None:
            self._crdt_task.cancel()
            self._crdt_task = None

        if self.relay is not None:
            await self.relay.stop()

        if self.bus is not None:
            try:
                await self.bus.emit(
                    event_type="daemon.stopped",
                    summary=f"daemon stopped: {reason}",
                    payload={"uptime_s": round(self.uptime_seconds, 1)},
                )
            except Exception as exc:
                log.warning("daemon.final_event_failed", error=str(exc))

        if self.ipc is not None:
            await self.ipc.stop()

        if self.database is not None:
            await self.database.close()

        if not self._peer:
            self._remove_pidfile()
        shutdown_observability()
        log.info("daemon.stopped", reason=reason, uptime_s=round(self.uptime_seconds, 1))

    # --- process hygiene ---------------------------------------------------
    def _guard_already_running(self) -> None:
        pid_path = self.paths.pid_path
        if pid_path.exists():
            try:
                existing = int(pid_path.read_text(encoding="utf-8").strip())
            except (ValueError, OSError):
                existing = 0

            if existing and existing != os.getpid() and _pid_is_alive(existing):
                raise DaemonAlreadyRunningError(
                    f"a burrow daemon is already running (pid {existing})",
                    hint="Use `burrow daemon status` to inspect it, or `burrow daemon restart`.",
                    context={"pid": existing, "pidfile": str(pid_path)},
                )
            log.info("daemon.stale_pidfile", pid=existing)
            pid_path.unlink(missing_ok=True)

        if not is_windows() and self.paths.socket_path.exists():
            if socket_is_live(self.paths.socket_path):
                raise DaemonAlreadyRunningError(
                    "a burrow daemon is already listening on the control socket",
                    hint="Use `burrow daemon status`, or `burrow daemon stop`.",
                    context={"socket": str(self.paths.socket_path)},
                )
            self.paths.socket_path.unlink(missing_ok=True)

    def _write_pidfile(self) -> None:
        self.paths.pid_path.parent.mkdir(parents=True, exist_ok=True)
        self.paths.pid_path.write_text(str(os.getpid()), encoding="utf-8")

    def _remove_pidfile(self) -> None:
        self.paths.pid_path.unlink(missing_ok=True)

    def _install_signal_handlers(self) -> None:
        """Wire SIGINT/SIGTERM to a graceful stop.

        ``add_signal_handler`` is unavailable on Windows event loops, so the
        fallback is a plain KeyboardInterrupt path — the same graceful shutdown,
        just triggered one level up.
        """
        loop = asyncio.get_running_loop()
        for signal_name in ("SIGINT", "SIGTERM"):
            sig = getattr(signal, signal_name, None)
            if sig is None:
                continue
            # Windows does not implement add_signal_handler, and the loop may
            # already be closed by the time a late signal arrives. Neither is a
            # failure: this is a convenience over the IPC `daemon.stop` path.
            #
            # The callback is a bound method rather than a lambda. It routes
            # through _begin_shutdown so the signal path gets the same strong task
            # reference the IPC path does — it used to drop the task on the floor,
            # which is the same dangling-task bug in the one path that no test
            # exercises and no developer triggers by hand. A named method also
            # gives mypy a signature to check, which a default-argument lambda
            # does not: mypy reports "cannot infer type of lambda" and stops.
            with contextlib.suppress(
                NotImplementedError, RuntimeError
            ):  # pragma: no cover - Windows
                loop.add_signal_handler(sig, self._on_signal, sig)

    @property
    def uptime_seconds(self) -> float:
        return (now() - self._started_at).total_seconds()

    # --- control-plane handlers -------------------------------------------
    def handler_map(self) -> dict[str, AnyHandler]:
        """Method name -> handler, for this daemon.

        A mapping rather than a sequence of ``register`` calls, and that is the
        point: the CLI called 23 methods that nothing served, and the only way to
        notice was to run the daemon and read the error back. A mapping can be
        interrogated without a socket, so the drift alarm in
        ``openburrow-cli/tests/test_daemon_method_parity.py`` can assert that gap
        is empty rather than waiting for someone to hit it in the field.

        Public because the test is not the only legitimate reader: the relay and
        the web surface both want the request surface without opening a
        connection.
        """
        from openburrow.daemon.handlers import Handlers

        # Value type includes ``StreamHandler``: ``bus.stream`` answers with an
        # async generator, and the dispatcher branches on that at call time.
        handlers: dict[str, AnyHandler] = {
            # control plane
            "daemon.ping": self._h_ping,
            "daemon.status": self._h_status,
            "daemon.stop": self._h_stop,
            "daemon.health": self._h_health,
            "daemon.repos": self._h_repos,
            # sessions
            "session.create": self._h_session_create,
            "session.list": self._h_session_list,
            "session.show": self._h_session_show,
            "session.close": self._h_session_close,
            "session.resume": self._h_session_resume,
            # lanes
            "lane.start": self._h_lane_start,
            "lane.stop": self._h_lane_stop,
            "lane.status": self._h_lane_status,
            "lane.prompt": self._h_lane_prompt,
            "lane.attach": self._h_lane_attach,
            "lane.inbox": self._h_lane_inbox,
            "lane.lock": self._h_lane_lock,
            "lane.rollback": self._h_lane_rollback,
            # tasks
            "task.list": self._h_task_list,
            "task.get": self._h_task_get,
            # bus
            "bus.stream": self._h_bus_stream,
            "bus.tail": self._h_bus_tail,
            "notify.test": self._h_notify_test,
            "hook.list": self._h_hook_list,
            "standup.generate": self._h_standup,
            # adapters and policy
            "adapters.list": self._h_adapters_list,
            "governance.policy_check": self._h_policy_check,
            "governance.policy_show": self._h_policy_show,
            "recovery.requeue_orphans": self._h_recovery_requeue,
            "recovery.reset_breaker": self._h_recovery_reset_breaker,
            "recovery.clear_dead_letter": self._h_recovery_clear_dead_letter,
            "recovery.checkpoints": self._h_recovery_checkpoints,
            "git.inspect": self._h_git_inspect,
            "daemon.pause_admission": self._h_pause_admission,
        }

        # The coordination, knowledge, audit, export and Radar surface lives in
        # ``handlers.py``. Those were the 23 methods the CLI called and nothing
        # served: the engines were complete and correct, and every one of those
        # commands failed with `no handler for '<method>'`. Keeping the request
        # surface out of this file also leaves the lifecycle logic — which is
        # what the rest of this module is — readable on its own.
        handlers.update(Handlers(self).registrations())
        return handlers

    def _register_handlers(self) -> None:
        assert self.ipc is not None
        for method, handler in self.handler_map().items():
            self.ipc.register(method, handler)

    # --- daemon handlers ---------------------------------------------------
    async def _h_ping(self, params: dict) -> dict:
        self._requests_served += 1
        return {"pong": True, "version": __version__, "pid": os.getpid()}

    async def _h_status(self, params: dict) -> dict:
        assert self.sessions is not None and self.registry is not None
        return {
            "running": True,
            "api_version": "1",
            "version": __version__,
            "pid": os.getpid(),
            "uptime_s": round(self.uptime_seconds, 1),
            "endpoint": self.paths.ipc_endpoint,
            "repo_root": str(self.paths.repo_root),
            "requests_served": self._requests_served,
            **self.sessions.status(),
            "recovery": self.recovery.status() if self.recovery is not None else {},
            "chaos": self.chaos.status() if self.chaos is not None else {},
            "relay": self.relay.status() if self.relay is not None else {"enabled": False},
            "resources": self.resources.status() if self.resources is not None else {},
            "crdt": {
                "enabled": bool(self.settings.crdt_enabled),
                "available": bool(self.crdt and self.crdt.available),
                "sessions": len(self.crdt.docs) if self.crdt is not None else 0,
                **(
                    {"error": self.crdt.last_error}
                    if self.crdt is not None and self.crdt.last_error
                    else {}
                ),
            },
            "repos": self._repos_snapshot(),
        }

    def _repos_snapshot(self) -> list[dict[str, Any]]:
        items = [
            {
                "repo_root": str(self.paths.repo_root),
                "endpoint": self.paths.ipc_endpoint,
                "role": "primary",
                "active": True,
            }
        ]
        for root, peer in self.peer_daemons.items():
            items.append(
                {
                    "repo_root": root,
                    "endpoint": peer.paths.ipc_endpoint,
                    "role": "peer",
                    "active": True,
                }
            )
        return items

    async def _h_repos(self, params: dict) -> dict:
        """Item 68: list repos served by this daemon process."""
        return {"repos": self._repos_snapshot()}

    def _begin_shutdown(self, reason: str) -> None:
        """Start shutdown in the background, keeping a strong reference.

        asyncio holds only a weak reference to a running task, so a
        fire-and-forget shutdown can be garbage-collected before it ever runs —
        and then the caller has been told the daemon is stopping while it stays
        up. A command that reports success without doing the thing is the failure
        mode this project works hardest to avoid, and a shutdown that silently
        does not happen is its worst instance: the CLI says the daemon stopped,
        so nobody looks again.

        Shared by the IPC handler and the signal handler, because both need the
        same guarantee and the signal path is the one nobody exercises by hand —
        which is exactly what made it the easier of the two to leave broken.

        The done-callback exists because a task nobody awaits also swallows its
        own exception. Without it, a shutdown that raised would leave the daemon
        running with no log line explaining why.
        """
        task = asyncio.create_task(self.stop(reason=reason))
        self._shutdown_task = task
        task.add_done_callback(self._on_shutdown_finished)

    def _on_signal(self, sig: Any) -> None:
        """Bridge a POSIX signal to shutdown."""
        self._begin_shutdown(f"signal {sig.name}")

    async def _h_stop(self, params: dict) -> dict:
        self._begin_shutdown(str(params.get("reason", "cli request")))
        return {"stopping": True}

    def _on_shutdown_finished(self, task: asyncio.Task[Any]) -> None:
        """Surface an exception from the detached shutdown task.

        Nothing awaits ``stop()``, so without this the exception would surface
        only as asyncio's "task exception was never retrieved", logged at
        garbage-collection time — by which point the process has gone quiet and
        the message reads as noise rather than as the cause.
        """
        self._shutdown_task = None
        if task.cancelled():
            return
        exc = task.exception()
        if exc is not None:
            log.error("daemon.shutdown_task_failed", error=str(exc), exc_info=exc)

    async def _h_health(self, params: dict) -> dict:
        assert self.database is not None and self.registry is not None and self.bus is not None
        return {
            "database": await self.database.healthcheck(),
            "adapters": self.registry.available(),
            "bus": {"subscribers": self.bus.subscriber_count},
            "governance": {
                "enabled": self.config.governance.enabled,
                "max_delegation_depth": self.config.governance.max_delegation_depth,
                "authority_inheritance": self.config.governance.authority_inheritance,
            },
            "recovery": self.recovery.status() if self.recovery is not None else {},
            "notifications": {
                "enabled": self.config.settings.notify_enabled,
                "desktop": self.config.settings.notify_desktop,
                "webhooks": [
                    channel
                    for channel, url in (
                        ("slack", self.config.settings.slack_webhook_url),
                        ("discord", self.config.settings.discord_webhook_url),
                        ("teams", self.config.settings.teams_webhook_url),
                    )
                    if url
                ],
                "hooks_loaded": len(self.notifier.hooks) if self.notifier is not None else 0,
            },
            "chaos": self.chaos.status() if self.chaos is not None else {"enabled": False},
            "resources": self.resources.status() if self.resources is not None else {},
            "crdt": {
                "enabled": bool(self.settings.crdt_enabled),
                "available": bool(self.crdt and self.crdt.available),
                "sessions": len(self.crdt.docs) if self.crdt is not None else 0,
            },
            "repos": self._repos_snapshot(),
        }

    # --- session handlers --------------------------------------------------
    async def _h_session_create(self, params: dict) -> dict:
        assert self.sessions is not None
        session = await self.sessions.create_session(
            name=str(params.get("name") or "session"),
            description=str(params.get("description") or ""),
            branch=str(params.get("branch") or ""),
            base_branch=str(params.get("base_branch") or ""),
            owner=str(params.get("owner") or ""),
            tags=list(params.get("tags") or []),
            extra_branches=list(params.get("extra_branches") or []),
            lanes=params.get("lanes"),
        )
        return session.model_dump(mode="json")

    async def _h_session_list(self, params: dict) -> list[dict]:
        assert self.database is not None
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            open_only = bool(params.get("open_only", True))
            sessions = (
                await repo.open_sessions()
                if open_only
                else await repo.list_by(
                    __import__("openburrow.core.models", fromlist=["Session"]).Session
                )
            )
        return [s.summary() for s in sessions]

    async def _h_session_show(self, params: dict) -> dict:
        assert self.sessions is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        lanes = [_lane_view(r.lane) for r in self.sessions.running_lanes(session.id)]
        return {"session": session.model_dump(mode="json"), "running_lanes": lanes}

    async def _git_run(self, cwd: Path, *args: str) -> tuple[int, str, str]:
        """Run a read-only git command with a hard timeout and no shell."""
        try:
            process = await asyncio.create_subprocess_exec(
                self.config.settings.git_bin,
                *args,
                cwd=str(cwd),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except OSError as exc:
            return 127, "", str(exc)
        try:
            stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=5.0)
        except TimeoutError:
            process.kill()
            await process.wait()
            return 124, "", "git command timed out"
        return (
            int(process.returncode or 0),
            stdout.decode("utf-8", errors="replace").strip(),
            stderr.decode("utf-8", errors="replace").strip(),
        )

    async def _h_git_inspect(self, params: dict) -> dict:
        """Read-only git view for the dashboard's Git View and Review & Ship pages."""
        assert self.sessions is not None and self.database is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        limit = min(200, max(1, int(params.get("limit") or 40)))
        root = self.paths.repo_root

        _, branch, _ = await self._git_run(root, "rev-parse", "--abbrev-ref", "HEAD")
        _, head, _ = await self._git_run(root, "rev-parse", "--short", "HEAD")
        code, log_text, _ = await self._git_run(
            root,
            "log",
            "--all",
            f"-n{limit}",
            "--date=iso-strict",
            "--pretty=format:%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%D",
        )
        commits: list[dict[str, str]] = []
        if code == 0 and log_text:
            for line in log_text.splitlines():
                parts = line.split("\x1f")
                if len(parts) < 6:
                    continue
                commits.append(
                    {
                        "sha": parts[0],
                        "short": parts[1],
                        "author": parts[2],
                        "date": parts[3],
                        "subject": parts[4],
                        "refs": parts[5],
                    }
                )

        async with self.database.session() as db_session:
            lanes = await Repository(db_session).lanes_for_session(session.id)

        lane_views: list[dict[str, Any]] = []
        for lane in lanes:
            worktree = Path(lane.worktree_path) if lane.worktree_path else None
            entry: dict[str, Any] = {
                "lane_id": lane.id,
                "name": lane.name,
                "harness": lane.harness,
                "branch": lane.branch,
                "base_commit": lane.base_commit,
                "head_commit": lane.head_commit,
                "worktree": lane.worktree_path,
                "exists": bool(worktree and worktree.exists()),
                "status": [],
                "diffstat": "",
                "current_branch": "",
                "current_head": "",
            }
            if worktree and worktree.exists():
                _, current_branch, _ = await self._git_run(
                    worktree, "rev-parse", "--abbrev-ref", "HEAD"
                )
                _, current_head, _ = await self._git_run(worktree, "rev-parse", "--short", "HEAD")
                status_code, status_text, _ = await self._git_run(worktree, "status", "--porcelain")
                diff_code, diff_text, _ = await self._git_run(worktree, "diff", "--stat")
                entry["current_branch"] = current_branch
                entry["current_head"] = current_head
                if status_code == 0:
                    entry["status"] = [line for line in status_text.splitlines() if line]
                if diff_code == 0:
                    entry["diffstat"] = diff_text
            lane_views.append(entry)

        return {
            "session_id": session.id,
            "repo_root": str(root),
            "branch": branch,
            "head": head,
            "commits": commits,
            "lanes": lane_views,
        }

    async def _h_pause_admission(self, params: dict) -> dict:
        """Manually pause or resume new lane admission (panic pause control)."""
        assert self.sessions is not None
        paused = bool(params.get("paused", True))
        reason = str(params.get("reason") or ("paused from dashboard" if paused else ""))
        self.sessions.set_admission_paused(paused, reason=reason if paused else "")
        if self.bus is not None:
            await self.bus.emit(
                event_type="daemon.admission_paused" if paused else "daemon.admission_resumed",
                priority="blocking" if paused else "normal",
                summary=(
                    f"lane admission paused: {reason}" if paused else "lane admission resumed"
                ),
                payload={"paused": paused, "reason": reason},
            )
        return {"paused": paused, "reason": reason}

    async def _h_recovery_requeue(self, params: dict) -> dict:
        assert self.recovery is not None
        older = int(params.get("older_than_s") or 60)
        requeued = await self.recovery.requeue_orphans(older_than_s=older)
        return {"requeued": requeued, "count": len(requeued)}

    async def _h_recovery_reset_breaker(self, params: dict) -> dict:
        assert self.recovery is not None
        harness = str(params.get("harness") or "").strip()
        if not harness:
            return {"error": "harness is required"}
        return {"harness": harness, "breakers": self.recovery.reset_breaker(harness)}

    async def _h_recovery_clear_dead_letter(self, params: dict) -> dict:
        assert self.recovery is not None
        lane_id = str(params.get("lane") or "").strip()
        if not lane_id:
            return {"error": "lane is required"}
        return {"lane": lane_id, "recovery": self.recovery.clear_dead_letter(lane_id)}

    async def _h_recovery_checkpoints(self, params: dict) -> list[dict]:
        assert self.database is not None
        session_id = str(params.get("session") or "")
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            rows = await repo.list_by(Checkpoint, session_id=session_id)
        return [row.model_dump(mode="json") for row in rows]

    async def _h_session_resume(self, params: dict) -> dict:
        """Stage 12 resume: consume checkpoints and bring the lanes back up.

        Deliberately an IPC method rather than a `Sessions` internal: a resume
        is a first-class user action (`burrow session resume`), and the parity
        test holds every CLI-called method to the same registered-handler
        standard the original 23 were held to.
        """
        assert self.recovery is not None
        return await self.recovery.resume_session(
            str(params.get("session", "")),
            reason=str(params.get("reason") or "manual"),
        )

    async def _h_session_close(self, params: dict) -> dict:
        assert self.sessions is not None
        status = str(params.get("status") or "completed")
        session = await self.sessions.close_session(
            str(params.get("session", "")),
            status=SessionStatus(status)
            if status in {s.value for s in SessionStatus}
            else SessionStatus.COMPLETED,
        )
        await self._post_completion(session, status)
        return session.model_dump(mode="json")

    async def _post_completion(self, session: Any, status: str) -> None:
        """Fire the after-close integrations (items 226/227/228 email).

        Deliberately fire-and-forget: the session is already closed, so none of
        these can fail it. Every path reports into the log and the bus, never
        raises.
        """
        settings = self.config.settings
        tasks: list[asyncio.Task[None]] = []
        if settings.github_pr_on_complete or settings.github_status_checks:
            tasks.append(asyncio.create_task(self._github_on_complete(session, status)))
        if settings.email_digest_enabled:
            tasks.append(asyncio.create_task(self._email_on_complete(session)))
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _github_on_complete(self, session: Any, status: str) -> None:
        """Open the PR and/or post the commit status for a finished session."""
        from openburrow.daemon.github import open_pull_request, post_commit_status

        settings = self.config.settings
        if not settings.github_repo:
            log.warning("github.unconfigured", pr=settings.github_pr_on_complete)
            return
        success = status == "completed"
        summary = f"OpenBurrow session {session.name or session.id}: {status}"

        if settings.github_pr_on_complete:
            result = await open_pull_request(
                token=settings.github_token,
                repo=settings.github_repo,
                head_branch=session.branch,
                base_branch=session.base_branch,
                title=summary,
                body=(
                    f"Automated PR for OpenBurrow session `{session.name or session.id}`.\n\n"
                    f"Status: **{status}**\n\n"
                    "Generated by OpenBurrow — see the session reel for the full trace."
                ),
            )
            await self._github_report("github.pr", result, session.id)

        if settings.github_status_checks and session.head_commit:
            result = await post_commit_status(
                token=settings.github_token,
                repo=settings.github_repo,
                commit_sha=session.head_commit,
                state="success" if success else "failure",
                description=summary[:140],
            )
            await self._github_report("github.status", result, session.id)

    async def _github_report(self, event_type: str, result: Any, session_id: str) -> None:
        """Record one GitHub delivery outcome on the bus and in the log."""
        assert self.bus is not None
        level = log.info if result.ok else log.warning
        level(event_type, ok=result.ok, detail=result.detail)
        await self.bus.emit(
            event_type=event_type,
            session_id=session_id,
            summary=("opened" if result.ok else "failed") + f": {result.detail[:200]}",
            payload={"ok": result.ok, "detail": result.detail, "url": result.url},
        )

    async def _email_on_complete(self, session: Any) -> None:
        """Email the standup for this session to the digest recipients."""
        from openburrow.daemon.notify import build_standup, send_email_digest

        assert self.database is not None
        settings = self.config.settings
        async with self.database.session() as db_session:
            events = await BusEventLog(db_session).stream(session_id=session.id, limit=100_000)
        report = build_standup(events, session_name=session.name)
        sent = await asyncio.to_thread(
            send_email_digest,
            report,
            host=settings.smtp_host,
            port=settings.smtp_port,
            sender=settings.email_from,
            recipients=list(settings.email_digest_recipients),
            user=settings.smtp_user,
            password=settings.smtp_password,
            use_tls=settings.smtp_use_tls,
        )
        if sent:
            log.info("notify.email_sent", recipients=sent, session=session.id)

    # --- lane handlers -----------------------------------------------------
    async def _h_lane_start(self, params: dict) -> dict:
        assert self.sessions is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        lane = await self.sessions.start_lane(
            session,
            name=str(params.get("name") or "lane"),
            harness=str(params.get("harness") or self.config.adapters.default),
            role=str(params.get("role") or "peer"),
            owner=str(params.get("owner") or ""),
            claims=list(params.get("claims") or []),
        )
        return _lane_view(lane)

    async def _h_lane_attach(self, params: dict) -> dict:
        """Register a lane whose harness runs in the caller's own terminal pane.

        Returns the gated command, env and cwd for the pane to run: the policy
        gate and sandbox saw exactly this argv, so the pane must not alter it.
        """
        assert self.sessions is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        lane = await self.sessions.start_lane(
            session,
            name=str(params.get("name") or "agent"),
            harness=str(params.get("harness") or self.config.adapters.default),
            owner=str(params.get("owner") or ""),
            attached=True,
            in_place=bool(params.get("in_place", False)),
            groups=[str(g) for g in params.get("groups") or []],
        )
        running = next(r for r in self.sessions.running_lanes() if r.lane.id == lane.id)
        spec = running.adapter.attached_spec
        assert spec is not None  # attach() always sets it
        return {
            "lane": _lane_view(lane),
            "command": list(spec.command),
            "env": dict(spec.env),
            "cwd": str(spec.cwd),
        }

    async def _h_lane_inbox(self, params: dict) -> dict:
        """Messages queued for an attached pane to type in; also its heartbeat."""
        assert self.sessions is not None
        lane_id = str(params.get("lane", ""))
        running = next((r for r in self.sessions.running_lanes() if r.lane.id == lane_id), None)
        if running is None:
            return {"messages": [], "closed": True}
        return {"messages": running.adapter.drain_inbox(), "closed": False}

    async def _h_lane_stop(self, params: dict) -> dict:
        assert self.sessions is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        stopped = await self.sessions.stop_lane(lane.id, reason=str(params.get("reason", "")))
        return {"stopped": stopped, "lane_id": lane.id}

    async def _h_lane_status(self, params: dict) -> list[dict]:
        assert self.sessions is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        return [_lane_view(r.lane) for r in self.sessions.running_lanes(session.id)]

    async def _h_lane_lock(self, params: dict) -> dict:
        """Human-typing lock: block agent prompts while a person drives the lane.

        The lock lives in lane.metadata and is persisted, so it survives a view
        refresh; it is checked by lane.prompt before an A2A task is submitted.
        """
        assert self.sessions is not None and self.bus is not None and self.database is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        locked = bool(params.get("locked", True))
        by = str(params.get("by") or session.owner or self.sessions.human_id or "human")
        reason = str(params.get("reason") or "")
        lane.metadata["human_lock"] = locked
        lane.metadata["human_lock_by"] = by if locked else ""
        lane.metadata["human_lock_reason"] = reason if locked else ""
        async with self.database.session() as db_session:
            await Repository(db_session).save(lane)
        await self.bus.emit(
            event_type="lane.locked" if locked else "lane.unlocked",
            session_id=session.id,
            thread_id=session.thread_id,
            lane_id=lane.id,
            priority="blocking" if locked else "normal",
            summary=(
                f"{by} locked {lane.name} for human typing"
                if locked
                else f"{lane.name} unlocked for agent prompts"
            ),
            payload={"lane_id": lane.id, "locked": locked, "by": by, "reason": reason},
        )
        return _lane_view(lane)

    async def _h_lane_rollback(self, params: dict) -> dict:
        """Discard working-tree changes to one file inside a lane worktree."""
        assert self.sessions is not None and self.bus is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        raw_path = str(params.get("path") or "").strip()
        if not raw_path or raw_path.startswith("/") or ".." in Path(raw_path).parts:
            raise BusError(
                "rollback path must be a relative file inside the lane worktree",
                context={"path": raw_path, "lane_id": lane.id},
            )
        if not lane.worktree_path:
            raise BusError("lane has no worktree to roll back", context={"lane_id": lane.id})

        def _resolve_paths() -> tuple[Path, Path]:
            base = Path(lane.worktree_path).resolve()
            return base, (base / raw_path).resolve()

        root, target = await asyncio.to_thread(_resolve_paths)
        if root != target and root not in target.parents:
            raise BusError("rollback path escapes the lane worktree", context={"path": raw_path})
        code, _, detail = await self._git_run(root, "checkout", "--", raw_path)
        if code != 0:
            raise BusError(f"git checkout failed: {detail}", context={"path": raw_path})
        await self.bus.emit(
            event_type="lane.rolled_back",
            session_id=session.id,
            thread_id=session.thread_id,
            lane_id=lane.id,
            summary=f"{lane.name} rolled back {raw_path}",
            payload={"lane_id": lane.id, "path": raw_path},
        )
        return {"rolled_back": True, "path": raw_path, "lane_id": lane.id}

    async def _h_lane_prompt(self, params: dict) -> dict:
        assert self.sessions is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        if lane.metadata.get("human_lock"):
            holder = str(lane.metadata.get("human_lock_by") or "a human")
            raise BusError(
                f"lane {lane.name!r} is locked for human typing by {holder}",
                hint="Release the human-typing lock in the lane drawer before sending agent prompts.",
                context={"lane_id": lane.id, "locked_by": holder},
            )
        running = next((r for r in self.sessions.running_lanes() if r.lane.id == lane.id), None)
        if running is None:
            raise SessionNotFoundError(
                f"lane {lane.name!r} is not currently running",
                hint="Start it with `burrow lane start`, or check `burrow session show`.",
                context={"lane_id": lane.id},
            )
        if not running.adapter.is_running:
            # Fail here, before a task exists: otherwise the prompt hits a dead
            # transport ("Pty is closed") and the task sits open until --wait
            # times out, with nothing saying the harness was already gone.
            raise BusError(
                f"lane {lane.name!r} is not running: {_dead_lane_reason(running)}",
                hint="See `burrow session show` and `burrow daemon logs`; restart the lane "
                "once the cause is fixed.",
                context={"lane_id": lane.id, "status": str(lane.status)},
            )
        prompt = str(params.get("prompt") or "")
        authorized = (
            str(params.get("by") or "")
            or str(getattr(self.config.settings, "governance_human_id", "") or "")
            or session.owner
            or self.sessions.human_id
            or "human"
        )
        # Item 41/42: the prompt is an A2A task, not a fire-and-forget write.
        task = await self.sessions.lifecycle.submit(
            session_id=session.id,
            thread_id=session.thread_id or session.id,
            requester_lane=str(params.get("requester_lane") or ""),
            assignee_lane=lane.id,
            title=prompt[:80] or "lane prompt",
            instruction=prompt,
            authorized_by=authorized,
            step_id=str(params.get("step_id") or ""),
            parent_task_id=str(params.get("parent_task_id") or ""),
            delegation_id=str(params.get("delegation_id") or ""),
            delegation_depth=int(params.get("delegation_depth") or 0),
        )
        await self.sessions.lifecycle.start(task, note="prompt sent to lane")
        from openburrow.daemon.observability import span as _span

        with _span("lane.prompt", **{"lane.name": lane.name, "harness": lane.harness}):
            try:
                await running.adapter.send_prompt(lane, prompt)
            except Exception as exc:
                # The harness died between the check above and the write. Close
                # the task so nobody waits on it, and say why the pipe closed.
                why = _dead_lane_reason(running)
                await self.sessions.lifecycle.fail(task, error=f"prompt not delivered: {why}")
                raise BusError(
                    f"could not deliver the prompt to {lane.name!r}: {why}",
                    hint="See `burrow session show` and `burrow daemon logs`.",
                    context={"lane_id": lane.id, "transport_error": str(exc)},
                ) from exc
        self.sessions.record_lane_input(lane, prompt)
        if params.get("wait"):
            question = BusMessage(
                session_id=session.id,
                thread_id=session.thread_id or session.id,
                task_id=task.id,
                sender_lane=str(params.get("requester_lane") or ""),
                sender_human=authorized if not params.get("requester_lane") else "",
                recipients=[lane.id],
                subject=prompt[:80],
                body=prompt,
                intent=Performative.INFORM,
                requires_reply=True,
            )
            await self.sessions.lifecycle.request_input(
                task, message=question, reason="waiting for lane reply"
            )
        await self.bus.emit(  # type: ignore[union-attr]
            event_type="lane.prompted",
            session_id=session.id,
            lane_id=lane.id,
            task_id=task.id,
            task_state=str(task.state),
            summary=prompt[:200],
            payload={"prompt": prompt[:4096], "by": str(params.get("by") or "")},
        )
        return {
            "delivered": True,
            "lane_id": lane.id,
            "task_id": task.id,
            "task_state": str(task.state),
        }

    # --- notify / hooks / standup handlers ---------------------------------
    async def _h_notify_test(self, params: dict) -> dict:
        """Send one synthetic notification through every configured channel.

        The only honest way to test a notify setup is to fire it: a dry-run
        that rendered the payload would verify the formatter and nothing else.
        """
        if self.notifier is None:
            return {"dispatched": False, "reason": "notify_enabled is false"}
        summary = str(params.get("summary") or "OpenBurrow notification test")
        await self.notifier.handle_event(
            {
                "event_type": "notify.test",
                "session_id": str(params.get("session") or ""),
                "summary": summary,
                "payload": {"test": True},
            }
        )
        return {
            "dispatched": True,
            "desktop": self.config.settings.notify_desktop,
            "webhooks": [name for name, url, _ in self.notifier._webhooks()],
            "hooks": [hook.name for hook in self.notifier.hooks],
        }

    async def _h_hook_list(self, params: dict) -> list[dict]:
        """The hooks the daemon loaded, so `burrow hook list` reads the truth."""
        if self.notifier is None:
            return []
        return [
            {"name": hook.name, "command": hook.command, "on": hook.on}
            for hook in self.notifier.hooks
        ]

    async def _h_standup(self, params: dict) -> dict:
        """The overnight summary, built from the log (item 228)."""
        from openburrow.daemon.notify import build_standup

        assert self.sessions is not None and self.database is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        async with self.database.session() as db_session:
            events = await BusEventLog(db_session).stream(session_id=session.id, limit=100_000)
        return build_standup(events, session_name=session.name)

    # --- task handlers -----------------------------------------------------
    async def _h_task_list(self, params: dict) -> list[dict]:
        assert self.database is not None and self.sessions is not None
        session = await self.sessions.get_session(str(params.get("session", "")))
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            tasks = await (
                repo.blocking_tasks(session.id)
                if params.get("blocking_only")
                else repo.open_tasks(session.id)
            )
        return [t.summary() for t in tasks]

    async def _h_task_get(self, params: dict) -> dict | None:
        assert self.database is not None
        async with self.database.session() as db_session:
            task = await Repository(db_session).get(A2ATask, str(params.get("task", "")))
        return task.model_dump(mode="json") if task else None

    # --- bus handlers ------------------------------------------------------
    async def _h_bus_stream(self, params: dict) -> AsyncGenerator[dict[str, Any], None]:
        """Stream bus events. Returns an async generator so IPC frames each event."""
        assert self.bus is not None
        subscription = self.bus.subscribe(
            session_id=str(params.get("session") or ""),
            event_types=set(params.get("event_types") or []) or None,
        )
        idle = float(params.get("idle_timeout") or 30.0)
        async for event in self.bus.listen(subscription, idle_timeout=idle):
            yield event

    async def _h_bus_tail(self, params: dict) -> list[dict]:
        assert self.database is not None
        async with self.database.session() as db_session:
            log_reader = BusEventLog(db_session)
            return await log_reader.stream(
                session_id=str(params.get("session") or ""),
                since_seq=int(params.get("since_seq") or 0),
                limit=int(params.get("limit") or 100),
            )

    # --- adapter handlers --------------------------------------------------
    async def _h_adapters_list(self, params: dict) -> list[dict]:
        assert self.registry is not None
        return self.registry.describe_all()

    async def _h_policy_check(self, params: dict) -> dict:
        """Dry-run the policy gate.

        Exposed over IPC so the relay and the web dashboard consult the same
        object the daemon uses to decide whether to start a lane. A second
        implementation behind the HTTP surface is exactly how the CLI's copy
        drifted from its own documentation.
        """
        assert self.sessions is not None
        gate = self.sessions.policy_gate
        verdict = gate.check(
            str(params.get("command", "")),
            path=str(params.get("path", "") or ""),
            role=str(params.get("role", "") or "") or None,
        )
        return {**verdict.as_dict(), "enforce": gate.enforce}

    async def _h_policy_show(self, params: dict) -> dict:
        """The effective policy plus the settings that would do nothing."""
        assert self.sessions is not None
        gate = self.sessions.policy_gate
        return {
            **gate.policy.model_dump(mode="json"),
            "diagnostics": list(gate.diagnose()),
        }


def _pid_is_alive(pid: int) -> bool:
    """Cross-platform liveness check for a PID."""
    try:
        import psutil  # type: ignore[import-untyped]

        return psutil.pid_exists(pid)
    except ImportError:
        pass
    if is_windows():
        return False
    try:
        os.kill(pid, 0)
    except (OSError, ProcessLookupError):
        return False
    else:
        return True


async def run_daemon(repo_root: Path | str | None = None) -> int:
    """Entry point used by ``burrow daemon start`` and the console script."""
    config = load_config(repo_root)
    daemon = Daemon(config)
    try:
        await daemon.start()
    except DaemonAlreadyRunningError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"daemon failed to start: {exc}", file=sys.stderr)
        return 1

    try:
        await daemon.serve_forever()
    except (KeyboardInterrupt, asyncio.CancelledError):
        pass
    finally:
        await daemon.stop(reason="shutdown")
    return 0


__all__ = ["Daemon", "run_daemon"]
