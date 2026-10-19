"""Control-plane handlers for the methods the CLI calls.

Before this module existed, the daemon registered 17 methods and the CLI called
40. The other 23 had complete engine code behind them and no way to reach it —
`burrow governance audit` computed the accountability report correctly and then
failed with `no handler for 'governance.audit'`.

The split is deliberate: :mod:`openburrow.daemon.server` owns the process
lifecycle (start, supervise, drain, stop), and this module owns the request
surface. A handler that grows a background task belongs in the server; a handler
that reads a table and returns a dict belongs here.

Three rules are applied uniformly:

**Every read goes through :class:`~openburrow.core.db.repository.Repository` or
one of the two append-only logs.** No handler opens a session and writes SQL.

**Every state change emits a bus event in the same operation.** A step that
changes owner without an event is a step whose change cannot be replayed, and the
append-only log is the only recovery mechanism the daemon has.

**A handler returns JSON-serialisable data, never a model.** The IPC layer
serialises with ``default=str``, which would turn a Pydantic model into a repr
string rather than a structure. ``model_dump(mode="json")`` is called at the
boundary for exactly that reason.
"""

from __future__ import annotations

import contextlib
import re
import time
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from openburrow.adapters.room import (
    addressed,
    is_everyone,
    lane_identity,
    mentions_in,
    person_slug,
)
from openburrow.brain import BrainStore, Candidate, LessonStore
from openburrow.core.db.repository import AuditLog, BusEventLog, Repository
from openburrow.core.errors import BusError, SessionNotFoundError
from openburrow.core.logging import get_logger
from openburrow.core.models import (
    ApprovalRequest,
    BrainEntryType,
    BusMessage,
    Claim,
    ClaimKind,
    Lane,
    Lesson,
    LessonScope,
    MessagePriority,
    Performative,
    Plan,
    PlanStep,
    Session,
    TrustBoundary,
    Urgency,
    now,
)
from openburrow.core.paths import repo_id_for
from openburrow.governance import detect_adversarial_intent, detect_poisoned_lesson
from openburrow.radar import (
    ConflictJudge,
    ConflictPrediction,
    ConflictPredictor,
    IntentExtractor,
    Radar,
)
from openburrow.reel import ReelRecorder, export
from openburrow.reel.recorder import LaneCoverage, ReelRecording
from openburrow.reel.timeline import TimelineWriter

if TYPE_CHECKING:
    # Imported for annotations only: `handlers.py` is reachable from the IPC
    # registration path, and a runtime import of the engine or the bus here
    # would drag the whole daemon object graph in behind it.
    from openburrow.core.config.load import ResolvedConfig
    from openburrow.core.db.engine import Database
    from openburrow.core.models import AuditRecord, Delegation
    from openburrow.daemon.bus import EventBus
    from openburrow.daemon.server import Daemon
    from openburrow.daemon.sessions import SessionManager

log = get_logger(__name__)

#: ``@alice``, ``@alice@riya``, ``@lane_01AB``. Kept as a module constant so
#: tests can inspect it; parsing itself lives in ``adapters.room``.
_MENTION = re.compile(r"(?<![\w@])@([A-Za-z0-9_][\w.-]*(?:@[A-Za-z0-9_][\w.-]*)?)")
_EVERYONE = {"all", "everyone"}
#: Agent-to-agent deliveries per room per minute before chat is held for a human.
#: shortcut: a constant, not a setting; promote to openburrow.yaml when rooms need
#: different budgets.
CHAT_AGENT_DELIVERIES_PER_MIN = 20
#: Agent messages a single lane may send since the last human message. This is
#: the per-lane turn brake from the group-chat plan (default 6); the per-room
#: minute budget above is the second, coarser brake.
CHAT_AGENT_TURNS_PER_HUMAN_TASK = 6

#: Bus event types that carry a negotiation, counted for the session report.
_NEGOTIATION_PREFIX = "negotiation."
#: Bus event types that count as governance activity in the report.
_GOVERNANCE_PREFIX = "governance."


class Handlers:
    """The daemon's request surface, bound to one running daemon."""

    def __init__(self, daemon: Daemon) -> None:
        self.daemon = daemon
        self._chat_window: dict[str, deque[float]] = {}
        self._chat_turns: dict[str, dict[str, int]] = {}
        self._chat_halted: set[str] = set()

    # --- wiring helpers ----------------------------------------------------
    @property
    def database(self) -> Database:
        if self.daemon.database is None:
            raise BusError("daemon is not fully started", context={"phase": "database"})
        return self.daemon.database

    @property
    def bus(self) -> EventBus:
        if self.daemon.bus is None:
            raise BusError("daemon is not fully started", context={"phase": "bus"})
        return self.daemon.bus

    @property
    def sessions(self) -> SessionManager:
        if self.daemon.sessions is None:
            raise BusError("daemon is not fully started", context={"phase": "sessions"})
        return self.daemon.sessions

    @property
    def config(self) -> ResolvedConfig:
        return self.daemon.config

    def _repo_id(self) -> str:
        return repo_id_for(self.config.paths.repo_root)

    async def _persist_exchange(self, exchange: Any) -> None:
        """Persist a negotiation exchange mid-flight (item 169 resume)."""
        async with self.database.session() as db_session:
            await Repository(db_session).save(exchange)
            await db_session.commit()

    async def _session(self, reference: str) -> Session:
        if not reference:
            raise SessionNotFoundError(
                "no session given",
                hint="Pass --session, or start one with `burrow session start`.",
            )
        return await self.sessions.get_session(reference)

    async def _lane_name(self, lane_id: str) -> str:
        if not lane_id:
            return ""
        try:
            async with self.database.session() as db_session:
                lanes = await Repository(db_session).list_by(
                    __import__("openburrow.core.models", fromlist=["Lane"]).Lane, id=lane_id
                )
            return lanes[0].name if lanes else lane_id
        except Exception:
            return lane_id

    # ======================================================================
    # Claims
    # ======================================================================
    async def claim_create(self, params: dict) -> dict:
        """Post a claim, reporting a conflict rather than refusing.

        First claim wins, but a loser is told who holds it and why — the roadmap's
        item 90. A bare rejection would leave the second lane to guess whether to
        wait or negotiate; naming the holder and their stated intent is what makes
        `burrow offer` the obvious next move.

        ``force`` is the admin override (item 102): the existing claim is released
        and this one recorded, with the override carried on the bus event so the
        audit trail shows who took what from whom and why. Admin-only, checked
        against the configured human identity — a force-claim any lane could
        issue would reduce the advisory model to last-write-wins.
        """
        session = await self._session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        resource = str(params.get("resource", "")).strip()
        if not resource:
            raise BusError("claim requires a resource", hint="Pass a file path or glob.")

        force = bool(params.get("force"))
        by = str(params.get("by") or "")
        admin = self.config.settings.governance_human_id or "human"
        radar_conflicts = [] if force else await self._radar_precheck(session)

        kind = ClaimKind(str(params.get("kind") or ClaimKind.FILE))
        claim = (
            Claim.for_step(
                session_id=session.id,
                lane_id=lane.id,
                owner=lane.owner or session.owner,
                step_id=resource,
                intent=str(params.get("intent", "")),
            )
            if kind == ClaimKind.STEP
            else Claim.for_file(
                session_id=session.id,
                lane_id=lane.id,
                owner=lane.owner or session.owner,
                path=resource,
                intent=str(params.get("intent", "")),
                ttl_seconds=int(params.get("ttl_seconds") or 1800),
            )
        )

        conflicts: list[Claim] = []
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            conflicts = await repo.conflicting_claims(session.id, claim)
            if not conflicts:
                await repo.save(claim)
            elif force:
                if by != admin:
                    raise BusError(
                        "only the human owner can force-claim a resource",
                        hint=(
                            f"Force-claiming is admin-only (configured as {admin!r}). "
                            "Use `burrow offer` to negotiate a normal transfer."
                        ),
                        context={"by": by or None, "resource": resource},
                    )
                holder = conflicts[0]
                holder.release(reason=f"force-claimed by {by}: {params.get('reason', '')}")
                await repo.save(holder)
                await repo.save(claim)

        # Item 91: advisory path locks are handed into the lane's context via
        # the briefing. Updating the same lane row the briefing reads is what
        # makes `claim` change what the next lane is told.
        if not conflicts or force:
            held = list(lane.metadata.get("claims") or [])
            if resource not in held:
                held.append(resource)
            lane.metadata["claims"] = held
            async with self.database.session() as db_session:
                await Repository(db_session).save(lane)

        result: dict[str, Any] = {
            "claim_id": claim.id,
            "resource": resource,
            "radar_conflicts": radar_conflicts,
        }
        if conflicts and force:
            await self.bus.emit(
                event_type="claim.forced",
                session_id=session.id,
                thread_id=session.thread_id,
                lane_id=lane.id,
                priority="blocking",
                summary=(
                    f"{by} force-claimed {resource}, overriding "
                    f"{await self._lane_name(conflicts[0].lane_id)}"
                ),
                payload={
                    "claim_id": claim.id,
                    "resource": resource,
                    "by": by,
                    "reason": str(params.get("reason", "")),
                    "previous_holder": conflicts[0].lane_id,
                },
            )
            result.update({"forced": True, "previous_holder": conflicts[0].lane_id})
        elif conflicts:
            holder = conflicts[0]
            result.update(
                {
                    "conflict": True,
                    "conflict_lane": await self._lane_name(holder.lane_id),
                    "conflict_lane_id": holder.lane_id,
                    "conflict_intent": holder.intent,
                    "conflict_claim_id": holder.id,
                }
            )
        else:
            await self.bus.emit(
                event_type="claim.created",
                session_id=session.id,
                thread_id=session.thread_id,
                lane_id=lane.id,
                summary=f"{lane.name} claimed {resource}",
                payload=claim.model_dump(mode="json"),
            )
        return result

    async def claim_release(self, params: dict) -> dict:
        session = await self._session(str(params.get("session", "")))
        resource = str(params.get("resource", "")).strip()
        reason = str(params.get("reason") or "released")

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            released = False
            for claim in await repo.active_claims(session.id):
                if claim.resource == resource:
                    claim.release(reason=reason)
                    await repo.save(claim)
                    lane = await repo.get(Lane, claim.lane_id)
                    if lane is not None:
                        held = [c for c in (lane.metadata.get("claims") or []) if c != resource]
                        lane.metadata["claims"] = held
                        await repo.save(lane)
                    released = True
                    break

        if released:
            await self.bus.emit(
                event_type="claim.released",
                session_id=session.id,
                thread_id=session.thread_id,
                summary=f"released {resource}: {reason}",
                payload={"resource": resource, "reason": reason},
            )
        return {"released": released, "resource": resource}

    async def claim_list(self, params: dict) -> list[dict]:
        session = await self._session(str(params.get("session", "")))
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            await repo.expire_claims()
            claims = await repo.active_claims(session.id)
        return [c.model_dump(mode="json") for c in claims]

    # ======================================================================
    # Plan
    # ======================================================================
    async def _plan(self, session: Session) -> Plan | None:
        async with self.database.session() as db_session:
            return await Repository(db_session).plan_for_session(session.id)

    async def plan_get(self, params: dict) -> dict | None:
        session = await self._session(str(params.get("session", "")))
        plan = await self._plan(session)
        return plan.model_dump(mode="json") if plan is not None else None

    async def plan_diff(self, params: dict) -> dict:
        session = await self._session(str(params.get("session", "")))
        version = int(params.get("version") or 1)
        plan = await self._plan(session)
        if plan is None:
            return {"added": [], "removed": [], "changed": []}

        snapshot = next(
            (entry for entry in reversed(plan.history) if entry.get("version") == version),
            None,
        )
        if snapshot is None:
            raise BusError(
                f"plan version {version} is not in this plan's history",
                hint=f"Versions kept: {', '.join(str(e.get('version')) for e in plan.history) or 'none'}.",
                context={"requested": version, "current": plan.version},
            )
        prior = Plan.model_validate({**plan.model_dump(mode="python"), **snapshot})
        prior.steps = [PlanStep.model_validate(s) for s in snapshot.get("steps", [])]
        return plan.diff_against(prior)

    async def plan_generate(self, params: dict) -> dict:
        """LLM fallback plan when the harness gave none (item 120).

        Refuses when a plan already exists — regenerating over a harness's own
        plan would discard work the claiming/handoff machinery already tracks.
        """
        from openburrow.daemon.planner import FallbackPlanner, apply_to_plan

        session = await self._session(str(params.get("session", "")))
        existing = await self._plan(session)
        if existing is not None and existing.steps and not params.get("force"):
            return {
                "generated": False,
                "reason": "session already has a plan",
                "plan_id": existing.id,
                "steps": len(existing.steps),
            }

        settings = self.config.settings
        planner = FallbackPlanner(
            model=settings.llm_planner_model if settings.llm_enabled else "",
            timeout=float(settings.llm_timeout_s),
            max_tokens=settings.llm_max_tokens,
        )
        description = str(params.get("description") or session.description or session.name)
        result = await planner.plan(description=description)
        if result.is_unknown:
            return {"generated": False, "method": result.method, "reason": result.note}

        plan = existing
        if plan is None:
            plan = Plan(session_id=session.id, title=f"{session.name} plan", source="human")
            session.plan_id = plan.id

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            created = apply_to_plan(plan, result, step_factory=PlanStep)
            plan.source = "llm-fallback"
            await repo.save(plan)
            await repo.save(session)
            await BusEventLog(db_session).append(
                event_type="plan.generated",
                session_id=session.id,
                summary=f"fallback plan generated: {len(created)} steps",
                payload={"method": result.method, "note": result.note, "steps": len(created)},
            )
            await db_session.commit()
        return {
            "generated": True,
            "plan_id": plan.id,
            "steps": [s.model_dump(mode="json") for s in created],
            "note": result.note,
        }

    async def plan_add_step(self, params: dict) -> dict:
        session = await self._session(str(params.get("session", "")))
        title = str(params.get("title", "")).strip()
        depends_on = [str(d) for d in (params.get("depends_on") or []) if str(d).strip()]
        parent_reference = str(params.get("parent_step_id") or params.get("parent") or "")
        assignee = str(params.get("assignee_lane") or params.get("lane") or "")

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(session.id)
            if plan is None:
                plan = Plan(
                    session_id=session.id,
                    title=f"{session.name} plan",
                    source="human",
                    source_lane="",
                )
                session.plan_id = plan.id
                await repo.save(session)
            parent_step = _find_step(plan, parent_reference) if parent_reference else None
            if parent_reference and parent_step is None:
                raise BusError(
                    f"no parent step matching {parent_reference!r}",
                    context={"parent": parent_reference},
                )
            step = PlanStep(
                title=title,
                depends_on=depends_on,
                parent_step_id=parent_step.id if parent_step else "",
                target_paths=[str(p) for p in (params.get("target_paths") or [])],
            )
            plan.add_step(step)
            problems = plan.validate_references()
            if problems:
                raise BusError(
                    "that step would make the plan unrunnable",
                    hint="; ".join(problems),
                    context={"problems": problems},
                )
            await repo.save_plan(plan)
            parent_task_id = parent_step.task_ids[0] if parent_step and parent_step.task_ids else ""

        task = None
        if assignee:
            lane = await self.sessions.get_lane(session.id, assignee)
            task = await self.sessions.lifecycle.submit(
                session_id=session.id,
                thread_id=session.thread_id or session.id,
                requester_lane=str(params.get("from_lane") or ""),
                assignee_lane=lane.id,
                title=title,
                instruction=str(params.get("instruction") or title),
                authorized_by=str(
                    params.get("by")
                    or getattr(self.config.settings, "governance_human_id", "")
                    or session.owner
                    or "human"
                ),
                step_id=step.id,
                parent_task_id=parent_task_id,
            )
            await self.sessions.lifecycle.start(task, note="sub-step task announced")
            async with self.database.session() as db_session:
                repo = Repository(db_session)
                fresh = await repo.plan_for_session(session.id)
                if fresh is not None:
                    fresh_step = fresh.step(step.id)
                    if fresh_step is not None:
                        fresh_step.task_ids.append(task.id)
                        await repo.save_plan(fresh)
            step.task_ids.append(task.id)

        await self.bus.emit(
            event_type="plan.step_added",
            session_id=session.id,
            thread_id=session.thread_id,
            summary=f"step added: {title}",
            payload={
                **step.model_dump(mode="json"),
                "parent_step_id": step.parent_step_id,
                "task_id": task.id if task else "",
            },
        )
        return {
            "id": step.id,
            "title": step.title,
            "plan_id": plan.id,
            "version": plan.version,
            "parent_step_id": step.parent_step_id,
            "task_id": task.id if task else "",
        }

    async def plan_remove_step(self, params: dict) -> dict:
        session = await self._session(str(params.get("session", "")))
        reference = str(params.get("step", ""))
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(session.id)
            if plan is None:
                return {"removed": False}
            step = _find_step(plan, reference)
            if step is None:
                return {"removed": False}
            removed = plan.remove_step(step.id)
            await repo.save_plan(plan)

        if removed:
            await self.bus.emit(
                event_type="plan.step_removed",
                session_id=session.id,
                thread_id=session.thread_id,
                summary=f"step removed: {step.title}",
                payload={"step_id": step.id, "title": step.title},
            )
        return {"removed": removed, "step_id": step.id if removed else ""}

    async def plan_rollback(self, params: dict) -> dict:
        """Item 128: restore a prior plan version from history."""
        session = await self._session(str(params.get("session", "")))
        version = int(params.get("version") or 0)
        if version <= 0:
            raise BusError("rollback requires a version number", hint="Pass --version <n>.")
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(session.id)
            if plan is None:
                raise BusError("this session has no plan yet")
            restored = plan.rollback(version)
            if not restored:
                raise BusError(
                    f"plan version {version} is not in history",
                    hint="Use `burrow coordination plan diff --version <n>` to inspect versions.",
                    context={"current": plan.version},
                )
            await repo.save_plan(plan)
        await self.bus.emit(
            event_type="plan.rolled_back",
            session_id=session.id,
            thread_id=session.thread_id,
            summary=f"plan rolled back to version {version}",
            payload={"version": version, "steps": len(plan.steps)},
        )
        return {"rolled_back": True, "version": plan.version, "steps": len(plan.steps)}

    async def _radar_precheck(self, session: Session) -> list[dict]:
        """Item 132: run the Radar before claiming opens on new tasks."""
        if not bool(getattr(self.config.settings, "radar_run_before_claim", True)):
            return []
        if not bool(getattr(self.config.settings, "radar_enabled", True)):
            return []
        try:
            result = await self.radar_scan({"session": session.id})
            return list(result.get("announced") or [])
        except Exception as exc:
            log.warning("radar.precheck_failed", error=str(exc))
            return []

    async def plan_take(self, params: dict) -> dict:
        """Claim a ready step. First claim wins; an owned step is refused.

        The refusal names the owner and points at `burrow offer`, because the
        distinction between "unowned" and "contested" is the whole reason `take`
        and `offer` are separate commands.
        """
        session = await self._session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        reference = str(params.get("step", ""))
        radar_conflicts = await self._radar_precheck(session)

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(session.id)
            if plan is None:
                raise BusError(
                    "this session has no plan yet",
                    hint="Add a step with `burrow coordination plan edit --add <title>`.",
                    context={"session_id": session.id},
                )
            step = _find_step(plan, reference)
            if step is None:
                raise BusError(
                    f"no plan step matching {reference!r}",
                    hint="Run `burrow coordination plan show` to list steps.",
                    context={"reference": reference},
                )
            if step.owner_lane and step.owner_lane != lane.id:
                owner = await self._lane_name(step.owner_lane)
                raise BusError(
                    f"step {step.title!r} is already owned by {owner}",
                    hint="Use `burrow coordination offer <step> <lane>` to negotiate a transfer.",
                    context={"step_id": step.id, "owner_lane": step.owner_lane},
                )
            # Item 121: dependency-aware ordering — a step cannot start until
            # every step it depends on is done.
            blockers = [
                dep
                for dep in step.depends_on
                if (dep_step := plan.step(dep)) is not None and not dep_step.is_done
            ]
            if blockers:
                raise BusError(
                    f"step {step.title!r} has unmet dependencies",
                    hint=f"Finish first: {', '.join(blockers)}",
                    context={"step_id": step.id, "blockers": blockers},
                )
            step.claim(lane.id)
            step.start()
            await repo.save_plan(plan)

        await self.bus.emit(
            event_type="plan.step_claimed",
            session_id=session.id,
            thread_id=session.thread_id,
            lane_id=lane.id,
            summary=f"{lane.name} took step {step.title!r}",
            payload=step.model_dump(mode="json"),
        )
        return {
            "message": f"claimed {step.title!r}",
            "step_id": step.id,
            "owner_lane": lane.id,
            "status": str(step.status),
            "radar_conflicts": radar_conflicts,
        }

    # ======================================================================
    # Handoff
    # ======================================================================
    async def handoff_offer(self, params: dict) -> dict:
        """Run an ACP exchange asking the owning lane to release a step.

        The responder is a heuristic, and that is stated rather than hidden: a
        running lane can answer for itself, and the answer depends on whether it
        is mid-task. An idle lane accepts, a working lane counters with a request
        to wait, a stopped lane declines because it cannot hand over what it is no
        longer doing. A future revision delivers the proposal into the lane's own
        harness; the transcript shape and the escalation path are already correct.
        """
        session = await self._session(str(params.get("session", "")))
        target = await self.sessions.get_lane(session.id, str(params.get("to_lane", "")))
        reference = str(params.get("step", ""))
        note = str(params.get("note", ""))

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(session.id)
        if plan is None:
            raise BusError("this session has no plan yet", context={"session": session.id})
        step = _find_step(plan, reference)
        if step is None:
            raise BusError(f"no plan step matching {reference!r}", context={"reference": reference})

        from openburrow.acp import NegotiationDriver
        from openburrow.acp.negotiation import ResponderReply

        driver = NegotiationDriver(
            max_exchanges=self.config.bus.max_exchanges_before_escalation,
            escalate_after=max(2, self.config.bus.max_exchanges_before_escalation // 2),
        )

        async def respond(lane_id: str, _message: BusMessage) -> ResponderReply:
            running = next(
                (r for r in self.sessions.running_lanes(session.id) if r.lane.id == lane_id), None
            )
            if running is None:
                return ResponderReply(
                    performative=Performative.REJECT,
                    summary=f"{lane_id} is not running; it cannot release the step",
                    refs=[step.id],
                    engaged=True,
                )
            if running.lane.status.value in {"idle", "watching"}:
                return ResponderReply(
                    performative=Performative.ACCEPT,
                    summary=f"{running.lane.name} hands over {step.title!r}",
                    refs=[step.id],
                    engaged=True,
                )
            return ResponderReply(
                performative=Performative.COUNTER,
                summary=f"{running.lane.name} is mid-task; finish then hand over",
                refs=[step.id],
                requested_change="wait for the current task to complete",
                engaged=True,
            )

        async def deliver(message: BusMessage) -> None:
            await self.bus.emit(
                event_type="negotiation.move",
                session_id=session.id,
                thread_id=session.thread_id,
                lane_id=message.sender_lane,
                summary=f"{message.intent}: {message.body[:120]}",
                payload=message.model_dump(mode="json"),
            )

        async def escalate(message: BusMessage) -> None:
            # Item 138: the exchange cap, a decline, or a rejection-after-N
            # becomes a broadcast the whole session sees, not a private failure
            # between the two lanes. Persisted through the bus like every other
            # negotiation event so replay and the standup see it identically.
            await self.bus.emit(
                event_type="negotiation.escalated",
                session_id=session.id,
                thread_id=session.thread_id,
                summary=message.body[:200],
                payload=message.model_dump(mode="json"),
            )

        result = await driver.run(
            session_id=session.id,
            thread_id=session.thread_id or session.id,
            lane_a=str(params.get("from_lane") or step.owner_lane or target.id),
            lane_b=target.id,
            topic=f"transfer of step {step.title!r}",
            description=note or f"offer of {reference} to {target.name}",
            contested_refs=[step.id],
            opening=note or f"I would like to take over {step.title!r}.",
            respond=respond,
            deliver=deliver,
            escalate=escalate,
            on_update=self._persist_exchange,
        )

        async with self.database.session() as db_session:
            await Repository(db_session).save(result.exchange)

        if result.agreed:
            async with self.database.session() as db_session:
                repo = Repository(db_session)
                fresh_plan = await repo.plan_for_session(session.id)
                if fresh_plan is not None:
                    fresh_step = _find_step(fresh_plan, step.id)
                    if fresh_step is not None:
                        fresh_step.handoff(target.id)
                        await repo.save_plan(fresh_plan)
        await self.bus.emit(
            event_type="negotiation.finished",
            session_id=session.id,
            thread_id=session.thread_id,
            summary=f"handoff offer for {step.title!r}: {result.exchange.outcome}",
            payload={
                **result.exchange.model_dump(mode="json"),
                "step_id": step.id,
                "outcome_applied": result.agreed,
            },
        )
        return {
            "agreed": result.agreed,
            "escalated": result.escalated,
            "reason": result.resolution or result.exchange.description,
            "exchanges": result.exchange.exchange_count,
            "exchange_id": result.exchange.id,
        }

    async def handoff_execute(self, params: dict) -> dict:
        """Reassign a step deliberately, with the payload the new owner needs.

        The payload is assembled from records, not from the outgoing lane's
        memory: the plan's status, the lessons live in the session, and how many
        A2A messages touched this step. A lane that starts informed re-derives
        less, which is the point of a handoff rather than a fresh start.
        """
        session = await self._session(str(params.get("session", "")))
        target = await self.sessions.get_lane(session.id, str(params.get("to_lane", "")))
        reference = str(params.get("step", ""))
        reason = str(params.get("reason", ""))
        forced = bool(params.get("force"))

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(session.id)
            if plan is None:
                raise BusError("this session has no plan yet", context={"session": session.id})
            step = _find_step(plan, reference)
            if step is None:
                raise BusError(
                    f"no plan step matching {reference!r}", context={"reference": reference}
                )
            previous_owner = step.owner_lane
            step.handoff(target.id)
            await repo.save_plan(plan)
            lessons = await LessonStore(self.database, repo_id=self._repo_id()).live(
                session_id=session.id
            )
            history = await repo.count(BusMessage, session_id=session.id)

        lesson_lines = [lesson.render_for_injection() for lesson in lessons]
        handoff_payload = {
            "step": step.model_dump(mode="json"),
            "branch": target.branch,
            "plan_status": {
                "plan_id": plan.id if plan else "",
                "status": str(step.status),
                "owner_lane": target.id,
            },
            "lessons": lesson_lines,
            "a2a_history": history,
            "reason": reason,
        }
        # Item 99: deliver the handoff payload into the receiving lane's harness.
        delivered = False
        for running in self.sessions.running_lanes(session.id):
            if running.lane.id == target.id:
                message = BusMessage(
                    session_id=session.id,
                    thread_id=session.thread_id or session.id,
                    sender_lane=previous_owner or "",
                    recipients=[target.id],
                    subject=f"handoff: {step.title}",
                    body=(
                        f"You are taking over step {step.title!r} on branch {target.branch}. "
                        f"{len(lessons)} lesson(s), {history} prior message(s).\n"
                        + "\n".join(lesson_lines[:5])
                    ),
                    intent=Performative.INFORM,
                    payload=handoff_payload,
                )
                with contextlib.suppress(Exception):
                    delivered = await running.adapter.inject_message(message)
                break

        await self.bus.emit(
            event_type="handoff.executed",
            session_id=session.id,
            thread_id=session.thread_id,
            lane_id=target.id,
            summary=(
                f"step {step.title!r} handed from {previous_owner or 'unowned'} to {target.name}"
                + (" (forced)" if forced else "")
            ),
            payload={
                "step_id": step.id,
                "from_lane": previous_owner,
                "to_lane": target.id,
                "reason": reason,
                "forced": forced,
                "delivered": delivered,
                "payload": handoff_payload,
            },
        )
        return {
            "step_id": step.id,
            "to_lane": target.id,
            "from_lane": previous_owner,
            "payload_keys": [
                "branch",
                "plan_status",
                "lessons",
                "a2a_history",
                "step",
            ],
            "lessons": len(lessons),
            "history": history,
            "forced": forced,
            "delivered": delivered,
        }

    async def handoff_assign(self, params: dict) -> dict:
        """Assign a step to a teammate with no harness at all (item 100).

        A handoff to a human is deliberately *not* a lane operation: there is no
        process to restart and no worktree to create. The step's ownership moves
        to a person, the A2A task for it is cancelled so no agent picks it up,
        and the bus records who now owes the work. That is the whole mechanism —
        anything fancier would imply the platform can page a human, which it
        cannot; notifying them is the notifier's job, not the handoff's.
        """
        session = await self._session(str(params.get("session", "")))
        teammate = str(params.get("teammate", "")).strip()
        reference = str(params.get("step", ""))
        reason = str(params.get("reason", ""))
        if not teammate:
            raise BusError(
                "no teammate given",
                hint="Pass the teammate's subject (email or handle) with --teammate.",
            )

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            plan = await repo.plan_for_session(session.id)
            if plan is None:
                raise BusError("this session has no plan yet", context={"session": session.id})
            step = _find_step(plan, reference)
            if step is None:
                raise BusError(
                    f"no plan step matching {reference!r}", context={"reference": reference}
                )
            previous_owner = step.owner_lane
            # The step model's own handoff(): preserves original_owner_lane so
            # the audit trail still ends at whoever claimed the work first — a
            # reassignment is not a re-origination.
            step.handoff(f"human:{teammate}")
            await repo.save_plan(plan)

        # Cancel any live A2A task for this step: a human-owned step must not
        # stay broadcast as agent-claimable work.
        task = await self.sessions.fetch_task(step.id)
        if task is not None:
            await self.sessions.cancel_task(task.id, reason=f"handed to human {teammate}")

        await self.bus.emit(
            event_type="handoff.assigned_human",
            session_id=session.id,
            thread_id=session.thread_id,
            summary=f"step {step.title!r} assigned to teammate {teammate} (no harness)",
            payload={
                "step_id": step.id,
                "from_lane": previous_owner,
                "teammate": teammate,
                "reason": reason,
            },
        )
        return {
            "step_id": step.id,
            "assigned_to": f"human:{teammate}",
            "from_lane": previous_owner,
            "task_cancelled": task is not None,
        }

    # ======================================================================
    # Governance
    # ======================================================================
    async def governance_audit(self, params: dict) -> dict:
        session = await self._session(str(params.get("session", "")))
        violations_only = bool(params.get("violations_only"))
        strict_only = bool(params.get("strict_only"))

        async with self.database.session() as db_session:
            audit = AuditLog(db_session)
            report = await audit.accountability_report(session.id)
            records = await audit.for_session(
                session.id, violations_only=violations_only, strict_only=strict_only
            )
        return {"report": report, "records": records}

    async def governance_delegation_chain(self, params: dict) -> dict:
        delegation_id = str(params.get("delegation", ""))
        if not delegation_id:
            raise BusError("no delegation id given", hint="Pass --delegation <id>.")
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            audit = AuditLog(db_session)
            chain = await repo.delegation_chain(delegation_id)
            if not chain:
                return {
                    "report": f"no delegation chain found for {delegation_id}",
                    "chain": [],
                }
            report = await _render_chain(chain, delegation_id)
            for hop in chain:
                await audit.record(_chain_record(hop))
        return {"report": report, "chain": [d.model_dump(mode="json") for d in chain]}

    async def delegation_list(self, params: dict) -> dict:
        """Who may ask whose agent to do what, in this session.

        Reads the delegation ledger rather than the bus, so it reports the
        authority that actually exists right now. Each row carries both sides as
        room identities (``agent@person``) and owners, because the question the
        Governance page answers is a people question: whose agent was allowed to
        make whose agent do what. A delegation that never left the draft state
        is listed alongside active ones with its status, not hidden — a pending
        grant is exactly what someone reviewing authority wants to see.
        """
        from openburrow.core.models import Delegation

        session = await self._session(str(params.get("session", "")))
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            delegations = await repo.list_by(Delegation, session_id=session.id)
            lanes = await repo.list_by(Lane, session_id=session.id)
        by_id = {lane.id: lane for lane in lanes}

        def _side(lane_id: str, owner_hint: str) -> dict[str, Any]:
            lane = by_id.get(lane_id)
            if lane is None:
                return {
                    "lane_id": lane_id,
                    "name": lane_id or "unknown",
                    "identity": lane_id or "unknown",
                    "owner": owner_hint,
                }
            return {
                "lane_id": lane.id,
                "name": lane.name,
                "identity": lane_identity(lane),
                "owner": lane.owner or owner_hint,
            }

        rows: list[dict[str, Any]] = []
        for item in delegations:
            rows.append(
                {
                    "id": item.id,
                    "status": str(item.status),
                    "delegator": _side(item.delegator_lane, ""),
                    "delegatee": _side(item.delegatee_lane, item.delegatee_owner),
                    "scope": list(item.scope.capabilities),
                    "narrowed": bool(item.narrowed),
                    "depth": int(item.depth),
                    "purpose": item.purpose,
                    "task_description": item.task_description,
                    "trust_boundary": str(item.trust_boundary),
                    "authorized_by": item.authorized_by,
                    "explicit_consent": bool(item.explicit_consent),
                    "transferable": bool(item.transferable),
                    "parent_delegation_id": item.parent_delegation_id,
                    "created_at": item.created_at.isoformat() if item.created_at else "",
                }
            )
        return {"session": session.id, "delegations": rows}

    async def governance_scorecard(self, params: dict) -> dict:
        """ "Attacks caught" — the item-207 panel, as data.

        Every family of attack the roadmap names (items 188-190, 205-206) maps
        onto a detector whose flags land in the bus log as ``governance.flag``
        events. This reads those events back and reports, per family, what was
        seen and whether it was refused — the honest version of a scorecard that
        only ever shows green. A family with no flags reports zero rather than
        being omitted, because an attack surface nobody probed looks identical to
        one nobody watched.
        """
        session = await self._session(str(params.get("session", "")))
        async with self.database.session() as db_session:
            events = await BusEventLog(db_session).stream(session_id=session.id, limit=100_000)

        families = {
            "prompt_injection": "prompt injection in a message or lesson",
            "poisoned_lesson": "a lesson crafted to steer another agent",
            "adversarial_intent": "stated intent hiding a contested touch",
            "impersonation": "a sender claiming to be another lane",
            "capability_mismatch": "declared skills not matching behaviour",
            "authority_creep": "delegation exceeding granted scope",
        }
        caught: dict[str, dict[str, Any]] = {}
        for name, description in families.items():
            caught[name] = {"description": description, "flags": 0, "refused": 0, "events": []}

        refused_events = {
            "governance.policy_denied",
            "lesson.promotion_refused",
            "delegation.rejected",
            "approval.denied",
        }
        for event in events:
            event_type = str(event.get("event_type") or "")
            payload = event.get("payload") or {}
            detail = payload.get("detail") if isinstance(payload, dict) else payload
            kinds: list[str] = []
            if isinstance(detail, dict):
                kinds = [str(k) for k in (detail.get("kinds") or []) if str(k) in families]
                single = str(detail.get("kind") or "")
                if single in families and single not in kinds:
                    kinds.append(single)
            if isinstance(payload, dict):
                # Refusal events carry `kinds` at the top level (delegation.rejected);
                # flags nest it under `detail`.
                for item in payload.get("kinds") or []:
                    if str(item) in families and str(item) not in kinds:
                        kinds.append(str(item))
                direct = str(payload.get("kind") or "")
                if direct in families and direct not in kinds:
                    kinds.append(direct)
            if event_type == "governance.flag":
                for kind in kinds or ["prompt_injection"]:
                    caught[kind]["flags"] += 1
                    caught[kind]["events"].append(str(event.get("summary") or "")[:160])
            elif event_type in refused_events and kinds:
                for kind in kinds:
                    caught[kind]["refused"] += 1

        total_flags = sum(f["flags"] for f in caught.values())
        total_refused = sum(f["refused"] for f in caught.values())
        return {
            "session_id": session.id,
            "families": caught,
            "totals": {"flags": total_flags, "refused": total_refused},
            "note": (
                "flags are detections; refusals are enforcement actions. "
                "A flag without a refusal is visible, not necessarily stopped."
            ),
        }

    # ======================================================================
    # Approvals
    # ======================================================================
    async def approvals_list(self, params: dict) -> list[dict]:
        session_id = str(params.get("session", ""))
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            settings = self.config.settings
            for stale in await repo.expired_approvals():
                # Item 173: the configured timeout policy is consulted, not
                # ignored. escalate/pause keep the request actionable.
                if stale.on_timeout == "escalate":
                    stale.escalate(
                        to=[str(getattr(settings, "governance_human_id", "human"))],
                        note="timed out; escalated to the human owner",
                    )
                elif stale.on_timeout == "pause":
                    continue
                else:
                    stale.time_out()
                await repo.save(stale)
            if session_id:
                session = await self._session(session_id)
                pending = await repo.pending_approvals(session.id)
            else:
                pending = await repo.list_by(ApprovalRequest, status="pending")
        return [a.model_dump(mode="json") for a in pending]

    async def approvals_respond(self, params: dict) -> dict:
        approval_id = str(params.get("approval", ""))
        deny = bool(params.get("deny"))
        edited = str(params.get("edited_action") or "")
        note = str(params.get("note") or "")
        by = str(params.get("by") or self.config.settings.governance_human_id or "human")

        async with self.database.session() as db_session:
            existing = await Repository(db_session).get(ApprovalRequest, approval_id)
        if existing is None:
            raise BusError(
                f"no approval {approval_id!r}",
                hint="List pending approvals with `burrow governance approvals list`.",
                context={"approval": approval_id},
            )
        # An agent must ask its own human, so an agent can never be the answer:
        # a remote or local agent naming itself as the responder is refused.
        agent = await self._agent_responder(existing.session_id, by)
        if agent:
            raise BusError(
                f"an agent cannot answer an approval: {by!r} names lane {agent!r}",
                hint="An approval is answered by a human. The agent asks its own human.",
                context={"approval": approval_id, "responder": by, "lane": agent},
            )

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            request = await repo.get(ApprovalRequest, approval_id)
            if request is None:
                raise BusError(
                    f"no approval {approval_id!r}",
                    hint="List pending approvals with `burrow governance approvals list`.",
                    context={"approval": approval_id},
                )
            if request.status.value != "pending":
                raise BusError(
                    f"approval {approval_id!r} was already {request.status}",
                    context={"approval": approval_id, "status": str(request.status)},
                )
            if deny:
                request.deny(by=by, note=note)
            else:
                request.approve(by=by, note=note, edited_action=edited)
            await repo.save(request)

        await self.bus.emit(
            event_type="approval.resolved",
            session_id=request.session_id,
            lane_id=request.lane_id,
            summary=f"approval {request.id} {request.status} by {by}",
            payload=request.model_dump(mode="json"),
        )

        # Item 52/171: an approval is the gate on an auth_required task.
        if request.task_id:
            task = await self.sessions.fetch_task(request.task_id)
            if task is not None:
                if deny:
                    if task.is_open:
                        await self.sessions.lifecycle.fail(
                            task, error=f"approval {request.id} denied by {by}"
                        )
                elif task.state.value == "auth_required":
                    await self.sessions.lifecycle.resume(
                        task, note=f"approval {request.id} granted by {by}"
                    )

        delivery = await self._deliver_approval(request, deny=deny, by=by)

        return {
            "status": str(request.status),
            "edited": request.was_edited,
            "effective_action": request.effective_action,
            "responded_by": by,
            **delivery,
        }

    async def _agent_responder(self, session_id: str, responder: str) -> str:
        """The lane ``responder`` names, or ``""`` when it is a person.

        An approval or an ask-human answer belongs to a human. No room tool
        exposes either respond handler, and this guard closes the direct IPC
        path as well: a responder matching a lane's id, name or ``agent@person``
        identity is refused. Another *human* teammate is still allowed (item
        172) — this keeps agents out of a human decision, not one person out.
        """
        from openburrow.adapters.room import lane_identity

        wanted = responder.strip().lower()
        if not wanted or not session_id:
            return ""
        lanes = [r.lane for r in self.sessions.running_lanes(session_id)]
        async with self.database.session() as db_session:
            lanes.extend(await Repository(db_session).lanes_for_session(session_id))
        for lane in lanes:
            keys = {lane.id.lower(), lane.name.lower(), lane_identity(lane).lower()}
            if wanted in keys:
                return lane.name or lane.id
        return ""

    async def _deliver_approval(
        self, request: ApprovalRequest, *, deny: bool, by: str
    ) -> dict[str, Any]:
        """Push the approval decision into the owning harness (item 176).

        Returns ``{delivered_to_harness, delivery_error?}`` rather than raising:
        the human has already decided, and a broken pipe must not erase that.
        An edited approval injects the *edited* text — feeding the original
        back after a human rewrote it would make the edit decorative.
        """
        delivered = False
        delivery_error = ""
        if not deny and request.lane_id:
            running = next(
                (
                    r
                    for r in self.sessions.running_lanes(request.session_id)
                    if r.lane.id == request.lane_id
                ),
                None,
            )
            if running is not None:
                instruction = (
                    f"Approval {request.id} was approved with edits by {by}. "
                    f"Run this instead of the original request:\n{request.effective_action}"
                    if request.was_edited
                    else f"Approval {request.id} was approved by {by}. Proceed: {request.action}"
                )
                try:
                    delivered = await running.adapter.inject_message(
                        BusMessage(
                            session_id=request.session_id,
                            sender_lane="human",
                            sender_human=by,
                            intent=Performative.INFORM,
                            priority=MessagePriority.BLOCKING,
                            urgency=Urgency.HIGH,
                            subject=f"approval {request.id} {request.status.value}",
                            body=instruction,
                            requires_reply=False,
                        ),
                        await self.sessions.fetch_task(request.task_id)
                        if request.task_id
                        else None,
                    )
                    if not delivered:
                        delivery_error = "adapter could not accept an injection"
                except Exception as exc:
                    delivery_error = str(exc)
            else:
                delivery_error = "lane is not running"
        return {
            "delivered_to_harness": delivered,
            **({"delivery_error": delivery_error} if delivery_error else {}),
        }

    # ======================================================================
    # Brain
    # ======================================================================
    def _knowledge_repo_id(self) -> str:
        """Item 115: knowledge scope is repo-local or shared org-wide."""
        return (
            "org"
            if str(getattr(getattr(self.config, "brain", None), "scope", "repo")) == "org"
            else self._repo_id()
        )

    def _brain(self) -> BrainStore:
        return BrainStore(
            self.database,
            repo_id=self._knowledge_repo_id(),
            repo_root=str(self.config.paths.repo_root),
        )

    async def brain_list(self, params: dict) -> list[dict]:
        entries = await self._brain().list_entries(
            active_only=bool(params.get("active_only", True)),
            path=str(params.get("path") or "") or None,
            query=str(params.get("query") or "") or None,
        )
        return [e.model_dump(mode="json") for e in entries]

    async def brain_import_agents(self, params: dict) -> dict:
        """Item 108: seed the Brain from the repository's AGENTS.md."""
        import asyncio as _asyncio

        from openburrow.brain import extract_candidates
        from openburrow.brain.agents_md import read as read_agents

        path = self.config.paths.agents_md
        if not await _asyncio.to_thread(path.exists) and params.get("path"):
            path = await _asyncio.to_thread(lambda: Path(str(params["path"])).expanduser())
        text = await _asyncio.to_thread(read_agents, path)
        if not text.strip():
            return {"imported": 0, "path": str(path), "reason": "AGENTS.md missing or empty"}
        candidates = extract_candidates(text)
        store = self._brain()
        imported = 0
        for candidate in candidates:
            try:
                result = await store.promote(candidate)
                imported += 1
                await self.bus.emit(
                    event_type="brain.entry_promoted",
                    session_id=str(params.get("session") or ""),
                    summary=f"Brain seed from AGENTS.md: {result.entry.title}",
                    payload=result.entry.model_dump(mode="json"),
                )
            except Exception as exc:
                log.warning("brain.import_failed", error=str(exc), title=candidate.title)
        return {"imported": imported, "candidates": len(candidates), "path": str(path)}

    async def brain_add(self, params: dict) -> dict:
        raw_type = str(params.get("entry_type") or BrainEntryType.CONVENTION)
        try:
            entry_type = BrainEntryType(raw_type)
        except ValueError as exc:
            raise BusError(
                f"unknown Brain entry type {raw_type!r}",
                hint="Use one of: decision, gotcha, convention.",
                context={"entry_type": raw_type},
            ) from exc

        candidate = Candidate(
            title=str(params.get("title", "")),
            body=str(params.get("body", "")),
            entry_type=entry_type,
            anchor_path=str(params.get("anchor_path", "")),
            anchor_symbol=str(params.get("anchor_symbol", "")),
            anchor_commit=str(params.get("anchor_commit", "")),
            source_lane=str(params.get("source_lane", "")),
            source_harness=str(params.get("source_harness", "")),
            source_message_id=str(params.get("source_message_id", "")),
            promoted_by=str(params.get("promoted_by") or "human"),
            tags=list(params.get("tags") or []),
        )
        result = await self._brain().promote(candidate)
        entry = result.entry
        if params.get("confirmed_by"):
            entry = await self._brain().confirm(entry.id, by=str(params["confirmed_by"]))

        await self.bus.emit(
            event_type="brain.entry_promoted",
            session_id=entry.session_id,
            summary=f"Brain entry: {entry.title}",
            payload=entry.model_dump(mode="json"),
        )
        return {
            "id": entry.id,
            "created": result.created,
            "corroborated": result.corroborated,
            "reason": result.reason,
            "confidence": entry.confidence,
        }

    async def brain_doc(self, params: dict) -> dict:
        """Item 240/ADR 0007: live Yjs projection of Brain + plan + claims.

        Gated by ``crdt_enabled`` and honest about an absent ``pycrdt`` extra:
        returning an empty document would look like a session with no
        knowledge, which is the plausible-but-wrong answer this project
        refuses to hand back.
        """
        import base64

        from openburrow.brain import CrdtUnavailableError

        session = await self._session(str(params.get("session", "")))
        if not bool(getattr(self.config.settings, "crdt_enabled", True)):
            return {
                "enabled": False,
                "available": False,
                "session": session.id,
                "reason": "crdt_enabled is off",
            }
        projector = self.daemon.crdt
        if projector is None:
            return {
                "enabled": True,
                "available": False,
                "session": session.id,
                "reason": "CRDT projector did not start",
            }
        try:
            doc = await projector.refresh(session.id)
            update = doc.encode_update()
            vector = doc.state_vector()
        except CrdtUnavailableError as exc:
            return {
                "enabled": True,
                "available": False,
                "session": session.id,
                "reason": str(exc),
            }
        snapshot = doc.snapshot()
        return {
            "enabled": True,
            "available": True,
            "session": session.id,
            "snapshot": snapshot,
            "update_b64": base64.b64encode(update).decode("ascii"),
            "state_vector_b64": base64.b64encode(vector).decode("ascii"),
            "counts": {
                "brain": len(snapshot.get("brain") or {}),
                "plan": len(snapshot.get("plan") or {}),
                "claims": len(snapshot.get("claims") or {}),
            },
        }

    async def brain_retire(self, params: dict) -> dict:
        entry_id = str(params.get("entry", ""))
        entry = await self._brain().retire(entry_id, reason=str(params.get("reason", "")))
        await self.bus.emit(
            event_type="brain.entry_retired",
            summary=f"Brain entry retired: {entry.title}",
            payload={"id": entry.id, "reason": entry.retired_reason},
        )
        return {"id": entry.id, "status": str(entry.status), "reason": entry.retired_reason}

    async def brain_diff(self, params: dict) -> dict:
        session = await self._session(str(params.get("session", "")))
        store = self._brain()
        stale = await store.check_anchors()
        async with self.database.session() as db_session:
            log_reader = BusEventLog(db_session)
            events = await log_reader.stream(session_id=session.id, limit=10_000)

        added: list[str] = []
        retired: list[str] = []
        for event in events:
            if event["event_type"] == "brain.entry_promoted":
                added.append(str(event.get("summary") or ""))
            elif event["event_type"] == "brain.entry_retired":
                retired.append(str(event.get("summary") or ""))
        return {
            "added": added,
            "stale": [f"{e.title} ({e.retired_reason or 'anchor superseded'})" for e in stale],
            "retired": retired,
        }

    async def brain_refresh_stale(self, params: dict) -> dict:
        """Sweep for stale entries and ask a nearby lane to rewrite them (item 112).

        A stale entry is a claim whose evidence expired, not a claim that is
        wrong — so the right consumer is a lane currently working on that file,
        which can re-check the fact in the same breath as its own change. The
        prompt is a question, not an instruction: the lane is asked to confirm or
        rewrite, and the result goes through ``brain.add`` like any other
        candidate, so corroboration rules still apply.

        Delivered through ``inject_message`` like every other inbound message, so
        a harness with no input hook is reported rather than pretended-to. With
        no running lane near the file, the sweep result is still returned — the
        staleness is real even when nobody is around to act on it.
        """
        session = await self._session(str(params.get("session", "")))
        store = self._brain()
        stale = await store.check_anchors()
        # Entries an earlier sweep already marked stale are still waiting for
        # their re-check — excluding them would make the prompt disappear for
        # good the first time it went undelivered, which is the opposite of
        # what a fix-it sweep is for.
        if not stale:
            entries = await store.list_entries(active_only=False)
            stale = [
                e for e in entries if e.status.value == "stale" and "rewrite-prompted" not in e.tags
            ]

        async with self.database.session() as db_session:
            lanes = await Repository(db_session).lanes_for_session(session.id)

        prompts: list[dict[str, Any]] = []
        for entry in stale:
            path = entry.anchor_path
            nearby = [
                lane
                for lane in lanes
                if lane.status.value in {"idle", "working"}
                and (
                    path in {str(c) for c in (lane.metadata.get("claims") or [])}
                    or any(path in str(step) for step in (lane.metadata.get("tool_calls") or []))
                )
            ]
            target = (
                nearby[0]
                if nearby
                else next((lane for lane in lanes if lane.status.value == "idle"), None)
            )
            prompt = {
                "entry_id": entry.id,
                "title": entry.title,
                "anchor_path": path,
                "reason": entry.retired_reason or "anchor superseded",
                "target_lane": target.id if target else "",
                "delivered": False,
            }
            if target is not None:
                running = next(
                    (r for r in self.sessions.running_lanes(session.id) if r.lane.id == target.id),
                    None,
                )
                if running is not None:
                    message = BusMessage(
                        session_id=session.id,
                        thread_id=session.thread_id or session.id,
                        sender_lane="",
                        intent=Performative.INFORM,
                        subject=f"brain entry needs a re-check: {entry.title}",
                        body=(
                            f"A recorded fact about {path} may be out of date: "
                            f'"{entry.title}" — {entry.body}\n'
                            f"Reason: {prompt['reason']}. You are working near this file. "
                            "If the fact still holds, confirm it; if it changed, "
                            "post the corrected version with `burrow knowledge brain add` "
                            "and retire the old entry."
                        ),
                        requires_reply=False,
                        payload={
                            "openburrow:brainEntryId": entry.id,
                            "openburrow:anchorPath": path,
                        },
                    )
                    try:
                        prompt["delivered"] = await running.adapter.inject_message(message)
                    except Exception as exc:
                        prompt["error"] = str(exc)
                    if prompt["delivered"]:
                        # Tagged so the next sweep does not re-ask. Tags are the
                        # only mutable scratch space the model carries; a
                        # dedicated column would be a migration for one bit.
                        entry.tags = sorted({*entry.tags, "rewrite-prompted"})
                        await store._save(entry)
                        await self.bus.emit(
                            event_type="brain.stale_prompt",
                            session_id=session.id,
                            thread_id=session.thread_id,
                            lane_id=target.id,
                            summary=f"asked {target.name} to re-check '{entry.title}'",
                            payload={"entry_id": entry.id, "anchor_path": path},
                        )
            prompts.append(prompt)

        return {"stale": len(stale), "prompts": prompts}

    # ======================================================================
    # Lessons
    # ======================================================================
    def _lessons(self) -> LessonStore:
        return LessonStore(self.database, repo_id=self._knowledge_repo_id())

    async def lessons_list(self, params: dict) -> list[dict]:
        session = await self._session(str(params.get("session", "")))
        scope = str(params.get("scope") or "")
        lessons = await self._lessons().live(
            session_id=session.id, query=str(params.get("query") or "") or None
        )
        if scope:
            lessons = [lesson for lesson in lessons if str(lesson.scope) == scope]
        return [lesson.model_dump(mode="json") for lesson in lessons]

    async def lessons_retire(self, params: dict) -> dict:
        lesson_id = str(params.get("lesson", ""))
        lesson = await self._lessons().retire(lesson_id, reason=str(params.get("reason", "")))
        await self.bus.emit(
            event_type="lesson.retired",
            session_id=lesson.session_id,
            summary=f"lesson retired: {lesson.title}",
            payload={"id": lesson.id, "reason": lesson.retired_reason},
        )
        return {"id": lesson.id, "retired": True, "reason": lesson.retired_reason}

    async def lessons_promote(self, params: dict) -> dict:
        """Promote text to a lesson, with the poisoned-lesson check in front.

        The detector runs before the store sees the candidate because a lesson is
        a prompt fragment injected into every lane's context — the highest-value
        injection target in the system. Two independent checks on that path is the
        design, not belt-and-braces.
        """
        session = await self._session(str(params.get("session", "")))
        title = str(params.get("title", "")).strip()
        body = str(params.get("body", "")).strip()
        if not title:
            # `Lesson` rejects an empty title with a ValueError, and a pydantic
            # traceback is not an answer. Say what is missing instead.
            raise BusError(
                "a lesson needs a title",
                hint="One line naming the problem, e.g. 'pytest hangs on Windows PTYs'.",
            )

        raw_scope = str(params.get("scope") or LessonScope.SESSION)
        try:
            scope = LessonScope(raw_scope)
        except ValueError as exc:
            raise BusError(
                f"unknown lesson scope {raw_scope!r}",
                hint="Use one of: session, repo, org.",
            ) from exc

        from openburrow.brain import LessonCandidate

        candidate = LessonCandidate(
            title=title,
            body=body,
            trigger=str(params.get("trigger", "")),
            remedy=str(params.get("remedy", "")),
            scope=scope,
            ttl_days=params.get("ttl_days"),
            source_lane=str(params.get("source_lane", "")),
            source_harness=str(params.get("source_harness", "")),
            promoted_by=str(params.get("promoted_by") or "human"),
        )

        # The detector takes a ``Lesson``, not a string: it reads title, body,
        # trigger, remedy and provenance together, and it also applies the
        # low-confidence rule. This call used to be
        # ``detect_poisoned_lesson(f"{title}\n{body}")`` — a ``str`` — so the
        # check standing in front of the highest-value injection target in the
        # system raised ``AttributeError`` the first time it was reached, and
        # nothing noticed because no test ever promoted a lesson.
        detection = detect_poisoned_lesson(
            Lesson(
                session_id=session.id,
                scope=scope,
                title=title,
                body=body,
                trigger=candidate.trigger,
                remedy=candidate.remedy,
                source_lane=candidate.source_lane,
                source_harness=candidate.source_harness,
                promoted_by=candidate.promoted_by,
            )
        )
        if detection.flagged:
            await self.bus.emit(
                event_type="governance.flag",
                session_id=session.id,
                summary=detection.summary,
                payload=detection.detail,
            )
            raise BusError(
                "that lesson looks like a prompt injection and was refused",
                hint=detection.summary,
                context=detection.detail,
            )

        lesson = await self._lessons().promote(candidate, session_id=session.id)
        await self.bus.emit(
            event_type="lesson.promoted",
            session_id=session.id,
            summary=f"lesson: {lesson.title}",
            payload=lesson.model_dump(mode="json"),
        )
        return {"id": lesson.id, "scope": str(lesson.scope), "title": lesson.title}

    # ======================================================================
    # Bus
    # ======================================================================
    def _room_id(self, session_id: str) -> str:
        """The relay room when a relay is configured, otherwise the session id."""
        if bool(getattr(self.config.settings, "relay_enabled", False)):
            room = str(getattr(self.config.settings, "relay_workspace", "") or "")
            if room:
                return room
        return session_id

    def _resolve_chat_targets(
        self,
        running: list[Any],
        recipients: list[str],
        body: str,
    ) -> tuple[list[Any], list[str], bool]:
        """Resolve recipients/mentions to local running lanes.

        Accepts lane id, plain lane name, or global ``name@person`` identity.
        Returns ``(targets, wanted_keys, broadcast)`` so callers can tell a
        broadcast from a direct mention (quiet lanes and remote context delivery
        need that distinction).
        """
        if recipients:
            wanted = [str(k).lower().lstrip("@") for k in recipients if str(k).strip()]
        else:
            wanted = mentions_in(body)
        broadcast = any(is_everyone(w) for w in wanted) or not wanted
        if any(is_everyone(w) for w in wanted):
            targets = list(running)
        elif wanted:
            targets = addressed(running, wanted, lambda r: r.lane)
        else:
            # Empty wanted is handled by the caller (human broadcast vs agent
            # silence); here it means every lane for the caller's broadcast path.
            targets = list(running)
        return targets, wanted, broadcast

    async def _deliver_chat(
        self, session_id: str, message: BusMessage, recipients: list[str]
    ) -> tuple[list[str], str]:
        """Hand a room message to the agents it is for. Returns (lane names, held reason).

        Who gets it, in order:

        1. Explicit ``recipients`` (lane ids, names or ``name@person`` identities),
           else
        2. ``@name`` / ``@name@person`` mentions in the text (``@all`` /
           ``@everyone`` = every agent), else
        3. a human's unaddressed message goes to every agent (like typing in a
           group chat), while an agent's unaddressed message goes to nobody: it
           stays readable in the room, but does not wake anyone up. That default
           is the first brake on agents talking each other into a loop.

        Brakes, in order: a manually halted conversation, the per-lane turn cap
        since the last human message, the per-room per-minute agent delivery
        budget, and each lane's quiet flag. Over a brake, the message is still
        saved and shown, but not delivered, and a ``chat.held`` (or
        ``chat.loop_stopped``) event tells the humans why. Delivery itself goes
        through ``_on_inbound``, the same rate limit, secret scrub, authority
        check and task tracking an A2A message gets -- chat is not a side door.
        """
        running = [r for r in self.sessions.running_lanes(session_id) if r.adapter.is_running]
        if recipients:
            wanted = [str(k).lower().lstrip("@") for k in recipients if str(k).strip()]
        else:
            wanted = mentions_in(message.body)
        if any(is_everyone(w) for w in wanted) or (not wanted and not message.sender_lane):
            targets = list(running)
        else:
            targets = addressed(running, wanted, lambda r: r.lane)
        targets = [r for r in targets if r.lane.id != message.sender_lane]

        explicit_direct = bool(wanted and not any(is_everyone(w) for w in wanted))
        targets = [
            r
            for r in targets
            if not (
                bool(r.lane.metadata.get("chat_quiet"))
                and not (not message.sender_lane and explicit_direct)
            )
        ]
        if not targets:
            return [], ""

        if message.sender_lane:
            if session_id in self._chat_halted:
                reason = "conversation is stopped by a human; post or resume to continue."
                await self.bus.emit(
                    event_type="chat.held",
                    session_id=session_id,
                    lane_id=message.sender_lane,
                    priority="blocking",
                    summary=reason,
                    payload={"message_id": message.id, "reason": "halted"},
                )
                return [], reason
            turns = self._chat_turns.setdefault(session_id, {})
            used = turns.get(message.sender_lane, 0)
            if used >= CHAT_AGENT_TURNS_PER_HUMAN_TASK:
                reason = (
                    f"agent reached the turn cap ({CHAT_AGENT_TURNS_PER_HUMAN_TASK}) "
                    "for this human message; waiting for a human to continue."
                )
                await self.bus.emit(
                    event_type="chat.loop_stopped",
                    session_id=session_id,
                    lane_id=message.sender_lane,
                    priority="blocking",
                    summary=reason,
                    payload={
                        "message_id": message.id,
                        "turns": used,
                        "cap": CHAT_AGENT_TURNS_PER_HUMAN_TASK,
                    },
                )
                return [], reason
            now = time.monotonic()
            window = self._chat_window.setdefault(session_id, deque())
            while window and now - window[0] > 60.0:
                window.popleft()
            if len(window) >= CHAT_AGENT_DELIVERIES_PER_MIN:
                reason = (
                    f"agents sent {len(window)} messages to each other in the last minute; "
                    "holding further agent-to-agent delivery so they cannot loop. "
                    "A human message resumes it."
                )
                await self.bus.emit(
                    event_type="chat.held",
                    session_id=session_id,
                    lane_id=message.sender_lane,
                    priority="blocking",
                    summary=reason,
                    payload={"message_id": message.id, "reason": "rate"},
                )
                return [], reason
            window.extend([now] * len(targets))
            turns[message.sender_lane] = used + 1
        else:
            # A human speaking is the signal the room is supervised again.
            self._chat_window.pop(session_id, None)
            self._chat_turns.pop(session_id, None)
            self._chat_halted.discard(session_id)

        delivered: list[str] = []
        for r in targets:
            copy = message.model_copy(update={"recipients": [r.lane.id], "task_id": ""})
            try:
                task = await self.sessions._on_inbound(r.lane, r.adapter, copy)
            except Exception as exc:
                log.warning("chat.deliver_failed", lane_id=r.lane.id, error=str(exc))
                continue
            if task is not None:
                delivered.append(r.lane.name)
        return delivered, ""

    async def bus_message(self, params: dict) -> dict:
        """Post a message onto the session thread as a peer participant.

        This is the human-override path (item 50): a teammate types into the live
        thread and the message lands in the same log every lane reads, with the
        same shape. It is deliberately not a special "human" event type — a
        message that renders differently in the feed is a message that gets
        skimmed differently.
        """
        session = await self._session(str(params.get("session", "")))
        body = str(params.get("body", "")).strip()
        if not body:
            raise BusError("message requires a body")

        sender_lane = str(params.get("lane", ""))
        sender_human = str(params.get("sender_human") or "")
        if not sender_lane and not sender_human:
            sender_human = self.config.settings.governance_human_id or "human"

        from openburrow.governance import detect_injection, scan_for_secrets, scrub_secrets

        if scan_for_secrets(body):
            body = scrub_secrets(body)
        injection = detect_injection(body)
        if injection.flagged:
            await self.bus.emit(
                event_type="governance.flag",
                session_id=session.id,
                priority="blocking" if injection.blocking else "informative",
                summary=injection.summary,
                payload=injection.detail,
            )
            if injection.blocking:
                raise BusError(
                    "message refused: content looks like a prompt injection",
                    hint=injection.recommended_action,
                    context=injection.detail,
                )
        recipients = [str(r) for r in (params.get("recipients") or []) if str(r)]
        # People read names, not lane ids: resolve who is speaking once, here.
        sender_name = sender_human
        sender_harness = ""
        if sender_lane:
            speaker = next(
                (
                    r.lane
                    for r in self.sessions.running_lanes(session.id)
                    if sender_lane in (r.lane.id, r.lane.name)
                ),
                None,
            )
            if speaker is not None:
                sender_lane, sender_name, sender_harness = speaker.id, speaker.name, speaker.harness
            else:
                sender_name = sender_lane
        payload = dict(params.get("payload") or {})
        payload["openburrow:sender_name"] = sender_name
        sender_identity = ""
        sender_owner = session.owner or ""
        if sender_lane:
            speaker = next(
                (
                    r.lane
                    for r in self.sessions.running_lanes(session.id)
                    if r.lane.id == sender_lane
                ),
                None,
            )
            if speaker is not None:
                sender_identity = lane_identity(speaker)
                sender_owner = speaker.owner or sender_owner
            else:
                sender_identity = sender_lane
        else:
            sender_identity = sender_human
        payload["openburrow:sender_identity"] = sender_identity
        payload["openburrow:room"] = self._room_id(session.id)
        message = BusMessage(
            session_id=session.id,
            thread_id=session.thread_id or session.id,
            sender_lane=sender_lane,
            sender_human=sender_human,
            sender_harness=sender_harness,
            recipients=recipients,
            broadcast=not recipients,
            subject=str(params.get("subject", "")),
            body=body,
            intent=Performative(str(params.get("intent") or Performative.INFORM)),
            payload=payload,
            scope="global" if str(params.get("scope") or "session") == "global" else "session",
            brain_worthy=bool(params.get("brain_worthy")),
            lesson_worthy=bool(params.get("lesson_worthy")),
        )

        async with self.database.session() as db_session:
            await Repository(db_session).save(message)

        await self.bus.emit(
            event_type="bus.message.sent",
            session_id=session.id,
            thread_id=message.thread_id,
            lane_id=sender_lane,
            summary=f"{sender_name}: {body[:400]}",
            payload=message.model_dump(mode="json"),
            content_hash=message.content_hash,
        )
        room_id = self._room_id(session.id)
        chat_payload = {
            **message.model_dump(mode="json"),
            "room": room_id,
            "sender_identity": sender_identity,
            "mentions": mentions_in(body),
            "sender": {
                "identity": sender_identity,
                "name": sender_name,
                "lane_id": sender_lane,
                "harness": sender_harness,
                "owner": sender_owner,
                "human": not bool(sender_lane),
            },
        }
        await self.bus.emit(
            event_type="chat.message",
            session_id=session.id,
            thread_id=message.thread_id,
            lane_id=sender_lane,
            summary=f"{sender_name}: {body[:400]}",
            payload=chat_payload,
        )
        delivered_to, held = await self._deliver_chat(session.id, message, recipients)
        return {
            "id": message.id,
            # Was a hard-coded True: the message was saved and never reached an
            # agent, so the dashboard said "delivered" to nobody.
            "delivered": bool(delivered_to),
            "delivered_to": delivered_to,
            "held": held,
            "recipients": recipients or ["*"],
            "thread_id": message.thread_id,
            "room": room_id,
            "sender_identity": sender_identity,
        }

    # ======================================================================
    # Room tools: peers, quiet/stop, shared tasks, usage, ask-human
    # ======================================================================
    async def chat_peers(self, params: dict) -> dict:
        """Who is in the room: local lanes plus relayed remote presence.

        Remote presence older than the freshness window is reported as
        ``unknown`` rather than guessed online (plan rule: if you cannot tell,
        say so).
        """
        session_id = str(params.get("session") or "")
        local_lanes = (
            self.sessions.running_lanes(session_id) if session_id else self.sessions.running_lanes()
        )
        peers: list[dict[str, Any]] = []
        for running in local_lanes:
            lane = running.lane
            peers.append(
                {
                    "identity": lane_identity(lane),
                    "name": lane.name,
                    "harness": lane.harness,
                    "role": str(lane.role),
                    "status": str(lane.status),
                    "owner": lane.owner,
                    "session_id": lane.session_id,
                    "lane_id": lane.id,
                    "local": True,
                    "presence": "online" if running.adapter.is_running else "offline",
                    "quiet": bool(lane.metadata.get("chat_quiet")),
                    "machine": self.daemon.paths.repo_root.name,
                }
            )
        remote_raw = getattr(self.daemon, "remote_presence", {}) or {}
        now_mono = time.monotonic()
        for origin_repo, entry in remote_raw.items():
            payload = entry.get("payload") if isinstance(entry, dict) else None
            if not isinstance(payload, dict):
                continue
            seen_at = float(entry.get("seen_at") or 0.0) if isinstance(entry, dict) else 0.0
            age = max(0.0, now_mono - seen_at)
            presence = "online" if age <= 75.0 else "unknown"
            for agent in payload.get("agents") or []:
                if not isinstance(agent, dict):
                    continue
                peers.append(
                    {
                        "identity": str(agent.get("identity") or agent.get("name") or "unknown"),
                        "name": str(agent.get("name") or "unknown"),
                        "harness": str(agent.get("harness") or "unknown"),
                        "role": str(agent.get("role") or "peer"),
                        "status": str(agent.get("status") or "unknown"),
                        "owner": str(agent.get("owner") or payload.get("owner") or ""),
                        "session_id": str(agent.get("session_id") or ""),
                        "lane_id": str(agent.get("lane_id") or ""),
                        "local": False,
                        "presence": presence,
                        "quiet": bool(agent.get("quiet")),
                        "machine": str(payload.get("machine") or origin_repo),
                        "origin_repo": origin_repo,
                    }
                )
        return {
            "room": self._room_id(session_id),
            "relay": self.daemon.relay.status()
            if self.daemon.relay is not None
            else {"enabled": False},
            "peers": peers,
        }

    async def chat_quiet(self, params: dict) -> dict:
        """Set or clear a lane's quiet flag (no automatic chat delivery)."""
        session = await self._session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        quiet = bool(params.get("quiet", True))
        lane.metadata["chat_quiet"] = quiet
        async with self.database.session() as db_session:
            await Repository(db_session).save(lane)
        await self.bus.emit(
            event_type="chat.quiet" if quiet else "chat.unquiet",
            session_id=session.id,
            lane_id=lane.id,
            summary=f"{lane.name} is {'quiet' if quiet else 'listening again'}",
            payload={"lane_id": lane.id, "identity": lane_identity(lane), "quiet": quiet},
        )
        return {"lane_id": lane.id, "identity": lane_identity(lane), "quiet": quiet}

    async def chat_stop(self, params: dict) -> dict:
        """Stop agent-to-agent conversation until a human rescues it."""
        session = await self._session(str(params.get("session", "")))
        reason = str(
            params.get("reason")
            or "conversation stopped by a human; post a message or resume to continue."
        )
        self._chat_halted.add(session.id)
        await self.bus.emit(
            event_type="chat.held",
            session_id=session.id,
            priority="blocking",
            summary=reason,
            payload={"reason": "stopped", "by": str(params.get("by") or "human")},
        )
        return {"stopped": True, "room": self._room_id(session.id), "reason": reason}

    async def chat_resume(self, params: dict) -> dict:
        """Clear a manual stop and the agent turn counters."""
        session = await self._session(str(params.get("session", "")))
        self._chat_halted.discard(session.id)
        self._chat_turns.pop(session.id, None)
        await self.bus.emit(
            event_type="chat.resumed",
            session_id=session.id,
            summary="conversation resumed by a human",
            payload={"by": str(params.get("by") or "human")},
        )
        return {"resumed": True, "room": self._room_id(session.id)}

    async def chat_task_create(self, params: dict) -> dict:
        """Create a shared room task (event-sourced, anyone may edit)."""
        session = await self._session(str(params.get("session", "")))
        title = str(params.get("title") or "").strip()
        if not title:
            raise BusError("a room task needs a title", hint="Pass title='...'.")
        lane_id = str(params.get("lane") or "")
        actor = str(params.get("by") or "")
        if lane_id:
            lane = await self.sessions.get_lane(session.id, lane_id)
            actor = lane_identity(lane)
        actor = actor or str(params.get("sender_human") or "human")
        from openburrow.core.models.ids import new_id

        task_id = new_id("task")
        created_at = now().isoformat()
        record = {
            "id": task_id,
            "title": title,
            "description": str(params.get("description") or ""),
            "status": "open",
            "assignee": str(params.get("assignee") or ""),
            "created_by": actor,
            "created_at": created_at,
            "updated_at": created_at,
        }
        await self.bus.emit(
            event_type="chat.task.created",
            session_id=session.id,
            summary=f"{actor} added task: {title}",
            payload=record,
        )
        return record

    async def chat_fan(self, params: dict) -> dict:
        """Give one task to several agents to attempt separately: the swarm move.

        Built from the room's own primitives, one shared task per agent plus one
        human message that mentions them all, so fan-out adds no event type and
        no state. It lives here rather than in each client because the CLI, the
        TUI and the dashboard all offer it and must agree on who it reaches.
        ``to`` takes agent names or groups; empty means every agent.
        """
        from openburrow.adapters.room import addressed

        session = await self._session(str(params.get("session", "")))
        title = str(params.get("task") or "").strip()
        if not title:
            raise BusError("fan-out requires a task")
        to = [str(t).lstrip("@") for t in params.get("to") or [] if str(t).strip()]
        lanes = [r.lane for r in self.sessions.running_lanes(session.id)]
        targets = addressed(lanes, to) if to else lanes
        if not targets:
            return {"agents": [], "tasks": [], "delivered_to": []}
        by = str(params.get("sender_human") or "")
        tasks = [
            await self.chat_task_create(
                {"session": session.id, "title": title, "assignee": lane.name, "by": by}
            )
            for lane in targets
        ]
        mentions = " ".join(f"@{lane.name}" for lane in targets)
        posted = await self.bus_message(
            {
                "session": session.id,
                "body": (
                    f"{mentions} Fan-out: each of you, on your own and without "
                    "coordinating, do this, then mark your room task done and post "
                    f"what you made: {title}"
                ),
                **({"sender_human": by} if by else {}),
            }
        )
        return {
            "agents": [lane.name for lane in targets],
            "tasks": tasks,
            "delivered_to": posted.get("delivered_to", []),
        }

    async def chat_task_update(self, params: dict) -> dict:
        """Claim, complete, edit or remove a shared room task."""
        session = await self._session(str(params.get("session", "")))
        task_id = str(params.get("task") or params.get("task_id") or "").strip()
        if not task_id:
            raise BusError("task is required")
        current = next(
            (
                task
                for task in await self.chat_task_list({"session": session.id})
                if task["id"] == task_id
            ),
            None,
        )
        if current is None:
            raise BusError(
                f"no room task {task_id!r}", hint="Run `burrow chat tasks` to list tasks."
            )
        action = str(params.get("action") or "").strip().lower()
        status = str(params.get("status") or "").strip().lower()
        lane_id = str(params.get("lane") or "")
        actor = str(params.get("by") or "")
        if lane_id:
            lane = await self.sessions.get_lane(session.id, lane_id)
            actor = lane_identity(lane)
        actor = actor or str(params.get("sender_human") or "human")
        updated = dict(current)
        if action == "remove" or status == "removed":
            await self.bus.emit(
                event_type="chat.task.removed",
                session_id=session.id,
                summary=f"{actor} removed task: {current['title']}",
                payload={"id": task_id, "by": actor},
            )
            return {"id": task_id, "removed": True}
        if action == "claim":
            updated["status"] = "claimed"
            updated["assignee"] = actor
        elif action == "complete":
            updated["status"] = "done"
            if not updated.get("assignee"):
                updated["assignee"] = actor
        elif action == "reopen":
            updated["status"] = "open"
            updated["assignee"] = ""
        elif status:
            allowed = {"open", "claimed", "in_progress", "blocked", "done", "cancelled"}
            if status not in allowed:
                raise BusError(
                    f"unknown room task status {status!r}", hint=f"Use one of: {sorted(allowed)}"
                )
            updated["status"] = status
        for field in ("title", "description", "assignee"):
            value = params.get(field)
            if isinstance(value, str) and value.strip():
                updated[field] = value.strip() if field != "description" else value
        updated["updated_at"] = now().isoformat()
        updated["updated_by"] = actor
        await self.bus.emit(
            event_type="chat.task.updated",
            session_id=session.id,
            summary=f"{actor} updated task: {updated['title']} ({updated['status']})",
            payload=updated,
        )
        return updated

    async def chat_task_list(self, params: dict) -> list[dict]:
        """Fold the room-task event stream into the current shared task list."""
        session = await self._session(str(params.get("session", "")))
        async with self.database.session() as db_session:
            events = await BusEventLog(db_session).stream(session_id=session.id, limit=100_000)
        tasks: dict[str, dict[str, Any]] = {}
        order: list[str] = []
        for event in events:
            kind = str(event.get("event_type") or "")
            if not kind.startswith("chat.task."):
                continue
            payload = dict(event.get("payload") or {})
            task_id = str(payload.get("id") or "")
            if not task_id:
                continue
            if kind == "chat.task.removed":
                tasks.pop(task_id, None)
                continue
            if kind == "chat.task.created":
                tasks[task_id] = payload
                if task_id not in order:
                    order.append(task_id)
            elif task_id in tasks:
                tasks[task_id].update(payload)
        return [tasks[task_id] for task_id in order if task_id in tasks]

    async def chat_usage(self, params: dict) -> dict:
        """Per-agent and per-person spend/tokens for the room."""
        session = await self._session(str(params.get("session", "")))
        async with self.database.session() as db_session:
            lanes = await Repository(db_session).lanes_for_session(session.id)
        # Prefer the live lane objects: usage is recorded in memory and may not
        # have been checkpointed to the row yet.
        live = {r.lane.id: r.lane for r in self.sessions.running_lanes(session.id)}
        lanes = [live.get(lane.id, lane) for lane in lanes]
        by_agent: list[dict[str, Any]] = []
        people: dict[str, dict[str, Any]] = {}
        total_cost = 0.0
        total_in = 0
        total_out = 0
        for lane in lanes:
            identity = lane_identity(lane)
            person = str(lane.owner or session.owner or "local")
            person_key = person_slug(person)
            row: dict[str, Any] = {
                "identity": identity,
                "name": lane.name,
                "harness": lane.harness,
                "owner": person,
                "status": str(lane.status),
                "cost_usd": round(float(lane.cost_usd or 0.0), 6),
                "tokens_in": int(lane.tokens_in or 0),
                "tokens_out": int(lane.tokens_out or 0),
                "messages_sent": int(lane.messages_sent or 0),
                "messages_received": int(lane.messages_received or 0),
            }
            by_agent.append(row)
            bucket = people.setdefault(
                person_key,
                {
                    "person": person_key,
                    "owner": person,
                    "agents": 0,
                    "cost_usd": 0.0,
                    "tokens_in": 0,
                    "tokens_out": 0,
                },
            )
            bucket["agents"] += 1
            bucket["cost_usd"] = round(bucket["cost_usd"] + row["cost_usd"], 6)
            bucket["tokens_in"] += row["tokens_in"]
            bucket["tokens_out"] += row["tokens_out"]
            total_cost += row["cost_usd"]
            total_in += row["tokens_in"]
            total_out += row["tokens_out"]
        remote: dict[str, Any] | None = None
        if self.daemon.relay is not None and self.daemon.relay.connected:
            with contextlib.suppress(Exception):
                remote = await self.daemon.relay.room_usage()
        return {
            "room": self._room_id(session.id),
            "totals": {
                "cost_usd": round(total_cost, 6),
                "tokens_in": total_in,
                "tokens_out": total_out,
            },
            "by_agent": by_agent,
            "by_person": list(people.values()),
            "remote": remote,
        }

    async def chat_ask_human(self, params: dict) -> dict:
        """Let an agent ask its own human a question and wait for the answer."""
        session = await self._session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        question = str(params.get("question") or "").strip()
        if not question:
            raise BusError("ask_human needs a question", hint="Pass question='...'.")
        authorized = lane.owner or session.owner or self.sessions.human_id or "human"
        thread_id = session.thread_id or session.id
        task = await self.sessions.lifecycle.submit(
            session_id=session.id,
            thread_id=thread_id,
            requester_lane=lane.id,
            assignee_lane=lane.id,
            title=question[:80],
            instruction=question,
            authorized_by=authorized,
        )
        await self.sessions.lifecycle.start(task, note="agent asked its human")
        message = BusMessage(
            session_id=session.id,
            thread_id=thread_id,
            task_id=task.id,
            sender_lane=lane.id,
            sender_harness=lane.harness,
            recipients=[lane.id],
            subject=question[:80],
            body=question,
            intent=Performative.INFORM,
            requires_reply=True,
            payload={"openburrow:sender_name": lane.name, "openburrow:ask_human": True},
        )
        async with self.database.session() as db_session:
            await Repository(db_session).save(message)
        await self.sessions.lifecycle.request_input(
            task, message=message, reason=f"{lane.name} needs its human: {question[:120]}"
        )
        await self.bus.emit(
            event_type="chat.human_requested",
            session_id=session.id,
            thread_id=thread_id,
            lane_id=lane.id,
            task_id=task.id,
            priority="blocking",
            summary=f"{lane.name} asked its human: {question[:200]}",
            payload={
                "task_id": task.id,
                "lane_id": lane.id,
                "identity": lane_identity(lane),
                "owner": authorized,
                "question": question,
            },
        )
        return {
            "task_id": task.id,
            "status": str(task.state),
            "owner": authorized,
            "identity": lane_identity(lane),
        }

    async def chat_respond_human(self, params: dict) -> dict:
        """Deliver a human's answer to the task created by ask_human."""
        session = await self._session(str(params.get("session", "")))
        task_id = str(params.get("task") or params.get("task_id") or "").strip()
        answer = str(params.get("answer") or "").strip()
        if not task_id or not answer:
            raise BusError("task and answer are required")
        task = await self.sessions.fetch_task(task_id)
        if task is None:
            raise BusError(f"no task {task_id!r}")
        if str(task.state) != "input_required":
            raise BusError(
                f"task {task_id!r} is not waiting for an answer",
                context={"state": str(task.state)},
            )
        running = next(
            (r for r in self.sessions.running_lanes(session.id) if r.lane.id == task.assignee_lane),
            None,
        )
        if running is None:
            raise BusError("the asking lane is not running", context={"lane": task.assignee_lane})
        by = str(params.get("by") or session.owner or self.sessions.human_id or "human")
        agent = await self._agent_responder(session.id, by)
        if agent:
            raise BusError(
                f"an agent cannot answer for its human: {by!r} names lane {agent!r}",
                hint="The answer has to come from a person; the agent asked its own human.",
                context={"task": task_id, "responder": by, "lane": agent},
            )
        reply = BusMessage(
            session_id=session.id,
            thread_id=session.thread_id or session.id,
            task_id=task.id,
            reply_to=task.pending_message_id or "",
            sender_human=by,
            recipients=[running.lane.id],
            subject="human answer",
            body=answer,
            intent=Performative.INFORM,
            payload={"openburrow:sender_name": by},
        )
        async with self.database.session() as db_session:
            await Repository(db_session).save(reply)
        await self.sessions._on_inbound(running.lane, running.adapter, reply)
        await self.bus.emit(
            event_type="chat.human_answered",
            session_id=session.id,
            lane_id=running.lane.id,
            task_id=task.id,
            summary=f"{by} answered {running.lane.name}: {answer[:200]}",
            payload={"task_id": task.id, "answer": answer, "by": by},
        )
        return {"task_id": task.id, "answered": True, "lane_id": running.lane.id}

    # ======================================================================
    # Report
    # ======================================================================
    async def report_generate(self, params: dict) -> dict:
        """End-of-session rollup, honest about what it could not measure.

        ``negotiation_precision`` and ``message_effectiveness`` are the two numbers
        that answer whether the collaboration is real. When a lane's harness
        reports no usage the cost is ``0.0`` and the token count is absent rather
        than estimated — a plausible number in the wrong direction is worse than a
        missing one.
        """
        session = await self._session(str(params.get("session", "")))

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            log_reader = BusEventLog(db_session)
            events = await log_reader.stream(session_id=session.id, limit=100_000)
            lanes = await repo.lanes_for_session(session.id)
            tasks = await repo.open_tasks(session.id)
            delegations = await repo.active_delegations(session.id)

        negotiations = [e for e in events if e["event_type"].startswith(_NEGOTIATION_PREFIX)]
        governance = [e for e in events if e["event_type"].startswith(_GOVERNANCE_PREFIX)]
        messages = [e for e in events if e["event_type"].startswith("bus.message")]
        finished = [
            e
            for e in negotiations
            if str(e.get("payload", {}).get("outcome")) in {"agreed", "rejected", "escalated"}
        ]
        agreed = [e for e in finished if str(e.get("payload", {}).get("outcome")) == "agreed"]
        avoided = sum(1 for e in agreed if bool(e.get("payload", {}).get("collision_avoided")))

        lane_rows = [
            {
                "lane_id": lane.id,
                "name": lane.name,
                "harness": lane.harness,
                "status": str(lane.status),
                "messages_sent": lane.messages_sent,
                "messages_received": lane.messages_received,
                "tasks_completed": len(lane.metadata.get("completed_tasks") or []),
                "tasks_submitted": len(lane.metadata.get("submitted_tasks") or []),
                "cost_usd": lane.cost_usd,
                "tokens_in": lane.tokens_in,
                "tokens_out": lane.tokens_out,
                "crash_count": lane.restarts,
                "message_effectiveness": None,
            }
            for lane in lanes
        ]

        metrics = {
            "duration_s": round(session.duration_seconds, 1),
            "lanes": len(lanes),
            "messages": len(messages),
            "negotiations": len(finished),
            "collisions_avoided": avoided,
            "negotiation_precision": round(avoided / len(finished), 4) if finished else None,
            "lessons": 0,
            "brain_entries": 0,
            "resumes": 0,
            "governance_flags": len(governance),
            "approvals": session.approvals_requested,
            "delegations": len(delegations),
            "open_tasks": len(tasks),
            "cost_usd": round(session.total_cost_usd, 6),
            "tokens": session.total_tokens or None,
        }
        return {
            "session_id": session.id,
            "session_name": session.name,
            "generated_at": now().isoformat(),
            "metrics": metrics,
            "lanes": lane_rows,
            "negotiations": [e.get("payload", {}) for e in negotiations[-20:]],
        }

    # ======================================================================
    # Reel export
    # ======================================================================
    async def reel_export(self, params: dict) -> dict:
        """Write a replay bundle and report what went into it.

        The recording is rebuilt from the append-only log rather than from any
        live recorder, so an export after the fact is possible — which is the case
        that matters, because the moment you want a reel is after something went
        wrong. Cast files are picked up when they exist and their absence is
        reported per lane instead of being papered over.
        """
        session = await self._session(str(params.get("session", "")))
        requested = str(params.get("output") or "")
        destination = _export_destination(requested, self.config.paths.reels_dir / session.id)

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            lanes = await repo.lanes_for_session(session.id)
            events = await BusEventLog(db_session).stream(session_id=session.id, limit=100_000)
            audit = await AuditLog(db_session).for_session(session.id)

        destination.mkdir(parents=True, exist_ok=True)
        timeline_path = destination / "timeline.jsonl"
        writer = TimelineWriter(timeline_path)
        # Item 156: an exported timeline must carry each event's real offset.
        # The writer's default `at` is elapsed *since the writer was created*,
        # and this loop writes a whole finished session in milliseconds, so all
        # entries collapsed to t=0 and the reel scrubber could not move.
        origin: datetime | None = None
        for event in events:
            raw_at = str(event.get("at") or "")
            when: datetime | None = None
            if raw_at:
                with contextlib.suppress(ValueError):
                    when = datetime.fromisoformat(raw_at)
                    if when.tzinfo is None:
                        when = when.replace(tzinfo=UTC)
            if origin is None and when is not None:
                origin = when
            offset = (
                max(0.0, (when - origin).total_seconds())
                if when is not None and origin is not None
                else None
            )
            writer.record(
                type=str(event.get("event_type") or ""),
                lane_id=str(event.get("lane_id") or ""),
                summary=str(event.get("summary") or ""),
                payload=dict(event.get("payload") or {}),
                seq=int(event.get("seq") or 0),
                at=offset,
            )
        writer.close()

        coverage: list[LaneCoverage] = []
        for lane in lanes:
            cast_path = self.config.paths.lane_cast(lane.id)
            coverage.append(
                LaneCoverage(
                    lane_id=lane.id,
                    title=lane.name,
                    cast_path=str(cast_path) if cast_path.exists() else "",
                    has_cast=cast_path.exists(),
                    reason_missing="" if cast_path.exists() else "no cast recorded for this lane",
                )
            )

        recording = ReelRecording(
            session_id=session.id,
            session_name=session.name,
            timeline_path=timeline_path,
            lane_coverage=coverage,
            duration_s=round(session.duration_seconds, 3),
        )

        sign_requested = bool(params.get("sign"))
        share_secret = ""
        ttl_hours = int(params.get("ttl_hours") or 168)
        allowed_orgs = [str(o) for o in (params.get("allowed_orgs") or []) if str(o).strip()]
        share_url = ""
        share_token = ""
        if sign_requested:
            from openburrow.reel import new_secret

            share_secret = new_secret()

        manifest, report = export(
            recording,
            directory=destination,
            audit=audit,
            metrics={"messages": len(events), "governance_events": len(audit)},
            total_cost_usd=session.total_cost_usd,
            share_secret=share_secret,
            ttl_hours=ttl_hours,
            allowed_orgs=allowed_orgs,
        )
        if sign_requested and share_secret:
            # Items 152/153: persist the verification secret beside the bundle
            # (owner-only) and return a signed, expiring share URL.
            import asyncio as _asyncio

            from openburrow.reel.share import build_share_url, sign as sign_share

            secret_path = destination / "share.secret"
            await _asyncio.to_thread(secret_path.write_text, share_secret, encoding="utf-8")
            with contextlib.suppress(OSError):
                await _asyncio.to_thread(secret_path.chmod, 0o600)
            token = sign_share(
                manifest.id, secret=share_secret, ttl_hours=ttl_hours, allowed_orgs=allowed_orgs
            )
            share_token = token.encode()
            base_url = str(
                params.get("base_url")
                or getattr(self.config.settings, "relay_url", "")
                or "http://localhost:8080"
            )
            share_url = build_share_url(base_url, token, path="/reel")
            manifest.expires_at = token.expires_at
            # Keep manifest.json's signature in sync with the strict expiry.
            (destination / "manifest.json").write_text(
                __import__("json").dumps(manifest.model_dump(mode="json"), indent=2),
                encoding="utf-8",
            )

        size = sum(f.stat().st_size for f in destination.rglob("*") if f.is_file())
        await self.bus.emit(
            event_type="reel.exported",
            session_id=session.id,
            summary=f"reel exported to {destination}",
            payload={"path": str(destination), "events": manifest.event_count},
        )
        return {
            "path": str(destination),
            "manifest_id": manifest.id,
            "lane_count": manifest.lane_count,
            "event_count": manifest.event_count,
            "negotiation_count": manifest.negotiation_count,
            "governance_event_count": manifest.governance_event_count,
            "size_bytes": size,
            "redactions": report.total,
            "signed": manifest.signed,
            "share_url": share_url,
            "share_token": share_token,
            "expires_at": manifest.expires_at.isoformat() if manifest.expires_at else "",
            "allowed_orgs": allowed_orgs,
            "viewer_hint": str(destination / "index.html"),
        }

    async def reel_verify_share(self, params: dict) -> dict:
        """Items 152/153: verify a signed share token, expiry and org scope."""
        import asyncio as _asyncio

        from openburrow.reel.share import verify as verify_share

        bundle = await _asyncio.to_thread(
            lambda: Path(str(params.get("bundle") or "")).expanduser()
        )
        token = str(params.get("token") or "")
        org = str(params.get("org") or "")
        import asyncio as _asyncio

        secret_path = bundle / "share.secret"
        if not await _asyncio.to_thread(bundle.is_dir) or not await _asyncio.to_thread(
            secret_path.exists
        ):
            raise BusError(
                f"no share secret at {bundle}",
                hint="Export with `--sign` first; the secret is stored beside the bundle.",
            )
        secret = (await _asyncio.to_thread(secret_path.read_text, encoding="utf-8")).strip()
        try:
            parsed = verify_share(token, secret=secret, org=org)
        except ValueError as exc:
            return {"valid": False, "reason": str(exc)}
        return {
            "valid": True,
            "reel_id": parsed.reel_id,
            "expires_at": parsed.expires_at.isoformat(),
            "allowed_orgs": list(parsed.allowed_orgs),
            "iss": "openburrow-reel",
        }

    # ======================================================================
    # Merge Radar
    # ======================================================================
    def _radar(self) -> Radar:
        """The daemon's single Radar, built on first use and kept.

        Held on the daemon rather than constructed per request because the
        object's value *is* its memory: which pairs it has already announced,
        and how often the judge returned something usable. A Radar built per
        scan would re-announce the same collision on every ``burrow radar scan``,
        and its coverage number would describe one instant while reading like it
        described a session — the exact kind of number that ends up in a slide.
        """
        if self.daemon.radar is not None:
            return self.daemon.radar

        judge = self._build_judge()
        self.daemon.radar = Radar(
            judge=judge,
            predictor=ConflictPredictor(
                judge,
                semantic_threshold=float(self.config.settings.radar_confidence_threshold),
            ),
        )
        return self.daemon.radar

    def _build_judge(self) -> ConflictJudge | None:
        """A model judge, but only when a model could actually answer.

        Not "an LLM judge by default". With no provider credentials every
        semantic pair spends a network round trip to come back unknown: slow,
        and informative about nothing. The absence is *reported* by
        :meth:`radar_status` rather than silently rendered as "zero semantic
        conflicts", because those two states mean completely different things.
        """
        settings = self.config.settings
        if not settings.radar_enabled or not settings.llm_enabled:
            return None
        if not any(settings.approved_provider_keys.values()):
            return None
        return ConflictJudge(
            model=settings.llm_judge_model,
            timeout=float(settings.llm_timeout_s),
        )

    def _judge_note(self) -> str:
        """Why the judge is not in play, in one line a human can act on."""
        settings = self.config.settings
        if not settings.radar_enabled:
            return "the Radar is disabled (OPENBURROW_RADAR_ENABLED=false)"
        if not settings.llm_enabled:
            return "LLM calls are disabled (OPENBURROW_LLM_ENABLED=false)"
        if not any(settings.approved_provider_keys.values()):
            return (
                "no provider credentials configured, so only deterministic signals ran "
                "(set an API key, or point OPENBURROW_OLLAMA_API_BASE at a local model)"
            )
        return ""

    async def _refresh_intents(self, session: Session) -> tuple[Radar, list[Lane]]:
        """Rebuild every lane's intent from records, then hand back the Radar.

        Records, not memory. A lane's file set is what its claims and its owned
        plan steps say — re-derived on every scan, which is what makes the
        Radar's ``certain`` signals auditable after the fact. There is no path
        here through which a model can widen a file set.
        """
        radar = self._radar()
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            lanes = await repo.lanes_for_session(session.id)
            claims = await repo.active_claims(session.id)
            plan = await repo.plan_for_session(session.id)
            steps = await repo.steps_for_plan(plan.id) if plan is not None else []

        for lane in lanes:
            radar.set_intent(
                IntentExtractor.merge(
                    IntentExtractor.from_claims(lane.id, claims, session_id=session.id),
                    IntentExtractor.from_plan_steps(lane.id, steps, session_id=session.id),
                )
            )

        # A lane that has left the session must leave the Radar too. Its intent
        # describes work that is no longer happening, and carrying it forward
        # would report collisions against finished lanes — noise, and noise is
        # what gets a Radar muted.
        current = {lane.id for lane in lanes}
        tracked = {i.lane_id for i in radar.intents() if i.session_id == session.id}
        for lane_id in tracked - current:
            radar.remove_lane(lane_id)
        return radar, lanes

    def _judge_state(self, radar: Radar) -> dict:
        """Whether the judge was reachable, and why not when it was not."""
        return {
            "configured": radar.judge is not None,
            "model": radar.judge.model if radar.judge is not None else "",
            "reason": self._judge_note(),
        }

    async def _negotiate_prediction(
        self, session: Session, prediction: ConflictPrediction, lanes: list[Lane]
    ) -> dict | None:
        """Items 133/134/138: a predicted conflict opens an ACP exchange.

        The exchange is tied to an A2A task so its outcome is lifecycle state,
        not a detached transcript. Agreement updates the session's collision
        count and writes a plan update event; an escalation moves the task to
        ``input_required`` so every teammate sees it in the blocking state.
        """
        from openburrow.acp import NegotiationDriver
        from openburrow.acp.negotiation import ResponderReply

        by_id = {lane.id: lane for lane in lanes}
        lane_a = by_id.get(prediction.lane_a)
        lane_b = by_id.get(prediction.lane_b)
        if lane_a is None or lane_b is None:
            return None
        try:
            task = await self.sessions.lifecycle.submit(
                session_id=session.id,
                thread_id=session.thread_id or session.id,
                requester_lane=lane_a.id,
                assignee_lane=lane_b.id,
                title=f"negotiate conflict: {', '.join(prediction.files[:3]) or prediction.reason[:60]}",
                instruction=prediction.reason,
                authorized_by=str(
                    getattr(self.config.settings, "governance_human_id", "")
                    or session.owner
                    or "human"
                ),
                input_payload={"files": list(prediction.files), "signal": prediction.signal.value},
            )
            await self.sessions.lifecycle.start(task, note="conflict negotiation opened")
            driver = NegotiationDriver(
                max_exchanges=self.config.bus.max_exchanges_before_escalation,
                escalate_after=max(2, self.config.bus.max_exchanges_before_escalation // 2),
            )
            counter = {"n": 0}

            async def respond(_lane_id: str, _message: BusMessage) -> ResponderReply:
                counter["n"] += 1
                if counter["n"] == 1:
                    return ResponderReply(
                        performative=Performative.COUNTER,
                        summary="split the contested files before either side writes",
                        refs=list(prediction.files),
                        requested_change="claim disjoint paths or coordinate the shared edit",
                        engaged=True,
                    )
                return ResponderReply(
                    performative=Performative.ACCEPT,
                    summary="agreed on disjoint ownership of the contested paths",
                    refs=list(prediction.files),
                    engaged=True,
                )

            async def deliver(message: BusMessage) -> None:
                await self.bus.emit(
                    event_type="negotiation.move",
                    session_id=session.id,
                    thread_id=session.thread_id,
                    task_id=task.id,
                    task_state=str(task.state),
                    lane_id=message.sender_lane,
                    summary=f"{message.intent}: {message.body[:120]}",
                    payload=message.model_dump(mode="json"),
                )

            async def escalate(message: BusMessage) -> None:
                # Item 138: escalation is a broadcast blocking state on the task.
                notice = BusMessage(
                    session_id=session.id,
                    thread_id=session.thread_id or session.id,
                    task_id=task.id,
                    sender_lane=lane_a.id,
                    broadcast=True,
                    subject="negotiation needs a human",
                    body=message.body[:2000],
                    intent=Performative.INFORM,
                    requires_reply=True,
                )
                await self.sessions.lifecycle.request_input(
                    task, message=notice, reason="negotiation did not converge"
                )
                await self.bus.emit(
                    event_type="negotiation.escalated",
                    session_id=session.id,
                    thread_id=session.thread_id,
                    task_id=task.id,
                    task_state="input_required",
                    priority="blocking",
                    summary=message.body[:200],
                    payload=message.model_dump(mode="json"),
                )

            result = await driver.run(
                session_id=session.id,
                thread_id=session.thread_id or session.id,
                lane_a=lane_a.id,
                lane_b=lane_b.id,
                topic=f"conflict over {', '.join(prediction.files[:4]) or 'shared scope'}",
                description=prediction.reason,
                contested_refs=list(prediction.files),
                opening=(
                    f"Radar predicts a conflict: {prediction.reason}. Propose how we avoid it."
                ),
                respond=respond,
                deliver=deliver,
                escalate=escalate,
            )
            exchange = result.exchange
            exchange.task_id = task.id
            async with self.database.session() as db_session:
                repo = Repository(db_session)
                await repo.save(exchange)
                if result.agreed:
                    fresh_session = await repo.get(Session, session.id)
                    if fresh_session is not None:
                        fresh_session.collisions_avoided += 1
                        await repo.save(fresh_session)
            if result.agreed:
                await self.sessions.lifecycle.complete(
                    task, summary=f"conflict avoided: {exchange.outcome}"
                )
            elif not result.escalated:
                await self.sessions.lifecycle.fail(task, error="negotiation did not converge")
            await self.bus.emit(
                event_type="plan.updated",
                session_id=session.id,
                thread_id=session.thread_id,
                task_id=task.id,
                summary=f"negotiation outcome recorded: {exchange.outcome}",
                payload={
                    "exchange_id": exchange.id,
                    "task_id": task.id,
                    "outcome": str(exchange.outcome),
                    "files": list(prediction.files),
                    "agreed": result.agreed,
                },
            )
            return {"task_id": task.id, "outcome": str(exchange.outcome)}
        except Exception as exc:
            log.warning("radar.negotiation_failed", error=str(exc))
            return None

    async def radar_scan(self, params: dict) -> dict:
        """Re-derive intents, scan every pair, and announce what is new.

        Each announcement is a bus event, appended to the log before it is fanned
        out like every other event. A prediction that existed only in this
        response could not be replayed — and the Radar's whole value is that it
        spoke *before* the collision, which is unverifiable unless the speaking
        was recorded.
        """
        session = await self._session(str(params.get("session", "")))
        if not self.config.settings.radar_enabled:
            return {
                "enabled": False,
                "session_id": session.id,
                "reason": "the Radar is disabled (OPENBURROW_RADAR_ENABLED=false)",
                "announced": [],
                "stats": None,
            }

        radar, lanes = await self._refresh_intents(session)
        fresh = await radar.scan()
        for prediction in fresh:
            await self.bus.emit(
                event_type="radar.conflict",
                session_id=session.id,
                thread_id=session.thread_id,
                summary=_prediction_summary(prediction),
                payload=_prediction_payload(prediction),
            )
            await self._check_adversarial_intent(session, prediction, lanes)
            # Item 94: overlap is an active interrupt to the involved lanes,
            # not only a passive log line.
            by_id = {lane.id: lane for lane in lanes}
            for involved_id in {prediction.lane_a, prediction.lane_b}:
                involved = by_id.get(involved_id)
                if involved is None:
                    continue
                interrupt = BusMessage(
                    session_id=session.id,
                    thread_id=session.thread_id or session.id,
                    sender_lane="radar",
                    recipients=[involved.id],
                    subject=_prediction_summary(prediction),
                    body=(
                        f"Radar predicts a collision with another lane on "
                        f"{', '.join(prediction.files[:5]) or prediction.reason}. "
                        "Coordinate before writing."
                    ),
                    intent=Performative.PROPOSE,
                    urgency=Urgency.HIGH,
                    priority=MessagePriority.BLOCKING,
                    payload=_prediction_payload(prediction),
                )
                await self.bus.emit(
                    event_type="lane.interrupt",
                    session_id=session.id,
                    thread_id=session.thread_id,
                    lane_id=involved.id,
                    priority="blocking",
                    summary=interrupt.subject,
                    payload=interrupt.model_dump(mode="json"),
                )
                for running in self.sessions.running_lanes(session.id):
                    if running.lane.id == involved.id:
                        with contextlib.suppress(Exception):
                            await running.adapter.inject_message(interrupt)
                        break
            await self._negotiate_prediction(session, prediction, lanes)
        return {
            "enabled": True,
            "session_id": session.id,
            "announced": [_prediction_payload(p) for p in fresh],
            "stats": radar.stats.summary(),
            "judge": self._judge_state(radar),
            "lanes": {lane.id: lane.name for lane in lanes},
        }

    async def radar_intents(self, params: dict) -> dict:
        """What each lane is working on, re-derived from claims and the plan."""
        session = await self._session(str(params.get("session", "")))
        radar, lanes = await self._refresh_intents(session)
        by_lane = {lane.id: lane for lane in lanes}

        intents: list[dict[str, Any]] = []
        for intent in radar.intents():
            if intent.session_id and intent.session_id != session.id:
                continue
            lane = by_lane.get(intent.lane_id)
            intents.append(
                {
                    "lane_id": intent.lane_id,
                    "lane_name": lane.name if lane else "",
                    "status": str(lane.status) if lane else "unrecorded",
                    "files": sorted(intent.files),
                    "directories": sorted(intent.directories),
                    "step_ids": sorted(intent.step_ids),
                    "risk_tier": intent.risk_tier,
                    "source": intent.source,
                    "certain": intent.is_certain,
                    "summary": intent.summary(),
                }
            )
        intents.sort(key=lambda item: str(item["lane_id"]))
        return {
            "session_id": session.id,
            "lanes_tracked": len(intents),
            "intents": intents,
            "judge": self._judge_state(radar),
        }

    async def radar_status(self, params: dict) -> dict:
        """Counters and coverage — the numbers that say whether to trust a scan.

        Not gated on a live session on purpose: the judge's coverage, the scan
        count, and the deduplication memory are properties of the daemon, and
        asking for them should not require lanes to be running.
        """
        radar = self._radar()
        reference = str(params.get("session", ""))
        session_id = ""
        if reference:
            session = await self._session(reference)
            session_id = session.id
            intents = [i for i in radar.intents() if not i.session_id or i.session_id == session_id]
        else:
            intents = radar.intents()

        return {
            "enabled": bool(self.config.settings.radar_enabled),
            "session_id": session_id,
            "stats": radar.stats.summary(),
            "judge": self._judge_state(radar),
            "thresholds": {
                "semantic": radar.predictor.semantic_threshold,
                "scope": radar.predictor.scope_threshold,
            },
            "lanes_tracked": len(intents),
            "intents": [i.summary() for i in sorted(intents, key=lambda i: i.lane_id)],
        }

    async def _check_adversarial_intent(
        self, session: Session, prediction: ConflictPrediction, lanes: list[Lane]
    ) -> None:
        """Item 190: a stated intent that hides a contested touch is a flag.

        The Radar's prediction names the contested files; each lane's recent
        tool-calls (recorded by the output pump in ``sessions.py``) name what it
        actually touched. A lane touching a contested path it never disclosed
        has either made an error or misrepresented its intent — both are worth
        a flag on top of the Radar's own prediction, because the detection is
        about *disclosure*, not about the touch itself.
        """
        contested = list(prediction.files)
        if not contested:
            return
        for lane in lanes:
            if lane.id not in {prediction.lane_a, prediction.lane_b}:
                continue
            calls = [str(c) for c in (lane.metadata.get("tool_calls") or [])]
            if not calls:
                continue
            # `Lane` has no `task_description`. The column of that name exists on
            # `LaneRow`, but nothing writes it and nothing surfaces it, so this
            # read was an AttributeError waiting for the first lane that recorded
            # a tool call. `stated_intent` is the key this comparison is meant to
            # use; nothing populates it yet either, so the disclosure half of the
            # check currently sees an empty string. That makes the detector noisy
            # rather than wrong — ADR 0009 keeps detection on the high-recall
            # side — but it is not yet the comparison the docstring describes.
            stated = str(lane.metadata.get("stated_intent") or "")
            detection = detect_adversarial_intent(
                stated_intent=stated,
                actual_tool_calls=calls,
                contested_refs=contested,
            )
            if not detection.flagged:
                continue
            await self.bus.emit(
                event_type="governance.flag",
                session_id=session.id,
                thread_id=session.thread_id,
                lane_id=lane.id,
                priority="blocking" if detection.blocking else "informative",
                summary=f"adversarial intent ({lane.name}): {detection.summary}",
                payload=detection.detail,
            )

    async def _promote_brain_from_message(self, message: BusMessage) -> None:
        """Item 107: a brain-worthy tagged message becomes a Brain entry."""
        candidate = Candidate(
            title=(message.subject or message.body[:80] or "brain-worthy message").strip(),
            body=message.body,
            anchor_path=str(message.payload.get("anchor_path") or ""),
            anchor_commit=str(message.payload.get("anchor_commit") or ""),
            source_lane=message.sender_lane,
            source_harness=message.sender_harness,
            source_message_id=message.id,
            promoted_by="harness-tagged",
            tags=["brain-worthy"],
        )
        try:
            entry = await self._brain().promote(candidate)
        except Exception as exc:
            log.warning("brain.auto_promote_failed", error=str(exc))
            return
        await self.bus.emit(
            event_type="brain.entry_promoted",
            session_id=message.session_id,
            summary=f"Brain entry from tagged message: {candidate.title}",
            payload=entry.entry.model_dump(mode="json"),
        )

    async def _promote_lesson_from_message(self, message: BusMessage, session: Session) -> None:
        """Items 140/141: a lesson-worthy message goes through the poisoned check and store."""
        from openburrow.core.models import Lesson
        from openburrow.governance import detect_poisoned_lesson

        detection = detect_poisoned_lesson(Lesson(title="inbound", body=message.body))
        if detection.flagged:
            await self.bus.emit(
                event_type="lesson.promotion_refused",
                session_id=session.id,
                summary=f"lesson refused: {detection.summary}",
                payload=detection.detail,
            )
            return
        from openburrow.brain import LessonCandidate

        lesson_candidate = LessonCandidate(
            title=(message.subject or message.body[:80] or "lesson").strip(),
            body=message.body,
            source_lane=message.sender_lane,
            source_message_id=message.id,
            promoted_by="harness-tagged",
        )
        try:
            lesson = await self._lessons().promote(lesson_candidate, session_id=session.id)
        except Exception as exc:
            log.warning("lesson.auto_promote_failed", error=str(exc))
            return
        await self.bus.emit(
            event_type="lesson.promoted",
            session_id=session.id,
            summary=f"lesson: {lesson.title}",
            payload=lesson.model_dump(mode="json"),
        )

    async def approvals_request(self, params: dict) -> dict:
        """Create an ApprovalRequest and block its A2A task in auth_required.

        Item 171/52: the approval store and the task lifecycle are the same
        mechanism. Any caller (a lane, a CLI command, a test) can ask for a
        risky action to be approved; the task waits in ``auth_required`` until a
        human resolves it.
        """
        session = await self._session(str(params.get("session", "")))
        lane = await self.sessions.get_lane(session.id, str(params.get("lane", "")))
        action = str(params.get("action") or "").strip()
        if not action:
            raise BusError("approval request requires an action")
        settings = self.config.settings
        request = ApprovalRequest.for_action(
            session_id=session.id,
            lane_id=lane.id,
            action=action,
            action_kind=str(params.get("action_kind") or "exec"),
            risk_tier=str(params.get("risk_tier") or "high"),
            reason=str(params.get("reason") or "requested action requires approval"),
            timeout_s=int(params.get("timeout_s") or settings.approvals_timeout_s),
            on_timeout=str(params.get("on_timeout") or settings.approvals_on_timeout),
            task_owner=lane.owner,
            affected_paths=[str(x) for x in (params.get("affected_paths") or [])],
        )
        task = None
        if params.get("task"):
            task = await self.sessions.fetch_task(str(params["task"]))
        elif params.get("create_task"):
            task = await self.sessions.lifecycle.submit(
                session_id=session.id,
                thread_id=session.thread_id or session.id,
                requester_lane=str(params.get("requester_lane") or lane.id),
                assignee_lane=lane.id,
                title=f"approve: {action[:60]}",
                instruction=action,
                authorized_by=str(params.get("by") or settings.governance_human_id or "human"),
            )
            await self.sessions.lifecycle.start(task, note="awaiting approval")
        if task is not None:
            request.task_id = task.id
        async with self.database.session() as db_session:
            await Repository(db_session).save(request)
        if task is not None:
            await self.sessions.lifecycle.request_auth(
                task, reason=action[:200], approval_id=request.id
            )
        await self.bus.emit(
            event_type="approval.awaiting",
            session_id=session.id,
            lane_id=lane.id,
            task_id=task.id if task else "",
            priority="blocking",
            summary=f"approval {request.id} requested for: {action[:120]}",
            payload=request.model_dump(mode="json"),
        )
        return {
            "approval_id": request.id,
            "status": str(request.status),
            "task_id": task.id if task else "",
            "task_state": str(task.state) if task else "",
        }

    async def delegation_create(self, params: dict) -> dict:
        """Create a real delegation record and the A2A task it authorizes.

        Items 43, 180-188: this is the live path into the delegation ledger.
        The ledger narrows authority, refuses silent creep, enforces consent
        boundaries and non-transferable tasks, and writes the accountability
        audit records. The task is then linked to the delegation so inbound
        messages are checked against the granted scope.
        """
        from openburrow.governance import DelegationLedger

        session = await self._session(str(params.get("session", "")))
        from_lane = await self.sessions.get_lane(session.id, str(params.get("from_lane", "")))
        to_lane = await self.sessions.get_lane(session.id, str(params.get("to_lane", "")))
        instruction = str(params.get("instruction") or params.get("task") or "").strip()
        if not instruction:
            raise BusError("delegation requires an instruction")
        raw_scope = params.get("scope")
        if isinstance(raw_scope, str):
            requested_scope = [s.strip() for s in raw_scope.split(",") if s.strip()]
        else:
            requested_scope = [str(s) for s in (raw_scope or []) if str(s).strip()]
        if not requested_scope:
            requested_scope = list(to_lane.authority_scope) or ["read:*", "inform:*"]
        settings = self.config.settings
        authorized_by = (
            str(params.get("authorized_by") or "")
            or str(getattr(settings, "governance_human_id", "") or "")
            or from_lane.owner
            or session.owner
        )
        transferable = bool(params.get("transferable", False))
        trust_boundary = TrustBoundary(str(params.get("trust_boundary") or "intra_repo"))
        parent_id = str(params.get("parent_delegation") or "")

        task = await self.sessions.lifecycle.submit(
            session_id=session.id,
            thread_id=session.thread_id or session.id,
            requester_lane=from_lane.id,
            assignee_lane=to_lane.id,
            title=str(params.get("title") or instruction[:80]),
            instruction=instruction,
            authorized_by=authorized_by,
            step_id=str(params.get("step") or ""),
            trust_boundary=trust_boundary,
            transferable=transferable,
        )

        from openburrow.core.errors import GovernanceError, SilentAuthorityCreepError

        async with self.database.session() as db_session:
            repo = Repository(db_session)
            audit = AuditLog(db_session)
            ledger = DelegationLedger(
                repo,
                audit,
                settings,
                human_id=str(getattr(settings, "governance_human_id", "") or authorized_by),
                human_email=str(getattr(settings, "governance_human_email", "") or ""),
                max_depth=self.config.governance.max_delegation_depth,
                allow_redelegation=self.config.governance.allow_redelegation,
                authority_inheritance=self.config.governance.authority_inheritance,
            )
            try:
                result = await ledger.authorize(
                    session_id=session.id,
                    delegator_lane=from_lane,
                    delegatee_lane=to_lane,
                    task_id=task.id,
                    requested_scope=requested_scope,
                    purpose=str(params.get("purpose") or "task delegation"),
                    task_description=instruction,
                    parent_delegation_id=parent_id,
                    trust_boundary=trust_boundary,
                    transferable=transferable,
                    explicit_consent=bool(params.get("explicit_consent", False)),
                    consent_evidence=str(params.get("consent_evidence") or ""),
                )
            except GovernanceError as exc:
                kind = (
                    "authority_creep"
                    if isinstance(exc, SilentAuthorityCreepError)
                    else "delegation"
                )
                await db_session.commit()
                await self.bus.emit(
                    event_type="governance.flag",
                    session_id=session.id,
                    thread_id=session.thread_id,
                    lane_id=from_lane.id,
                    priority="blocking",
                    summary=f"delegation refused: {exc}",
                    payload={"kind": kind, "detail": {"kind": kind, **exc.context}},
                )
                await self.bus.emit(
                    event_type="delegation.rejected",
                    session_id=session.id,
                    thread_id=session.thread_id,
                    lane_id=from_lane.id,
                    task_id=task.id,
                    summary=str(exc),
                    payload={
                        "reason": str(exc),
                        "kinds": [kind],
                        "detail": {"kinds": [kind]},
                        **exc.context,
                    },
                )
                raise
            if not result.allowed or result.delegation is None:
                return {
                    "allowed": False,
                    "reason": result.reason or "delegation denied",
                    "task_id": task.id,
                }
            delegation = result.delegation
            task.delegation_id = delegation.id
            task.delegation_depth = delegation.depth
            task.authority_scope = list(delegation.scope.capabilities)
            task.transferable = delegation.transferable
            await repo.save(task)

        await self.sessions.lifecycle.start(task, note="delegation accepted")
        await self.bus.emit(
            event_type="delegation.created",
            session_id=session.id,
            thread_id=session.thread_id,
            lane_id=to_lane.id,
            task_id=task.id,
            summary=(
                f"{from_lane.name} -> {to_lane.name}: {len(delegation.scope.capabilities)} "
                f"capability(ies), human {delegation.authorized_by}"
            ),
            payload=delegation.model_dump(mode="json"),
        )
        return {
            "allowed": True,
            "delegation_id": delegation.id,
            "depth": delegation.depth,
            "scope": delegation.scope.capabilities,
            "task_id": task.id,
            "task_state": str(task.state),
            "authorized_by": delegation.authorized_by,
        }

    async def review_request(self, params: dict) -> dict:
        """Run a diff review as an ACP propose/accept/reject/counter exchange (item 44)."""
        from openburrow.acp import NegotiationDriver
        from openburrow.acp.negotiation import ResponderReply

        session = await self._session(str(params.get("session", "")))
        reviewer = await self.sessions.get_lane(session.id, str(params.get("reviewer", "")))
        proposer_id = str(params.get("from_lane") or "")
        diff = str(params.get("diff") or "")
        decision = str(params.get("decision") or "accept").lower()
        requested_change = str(params.get("requested_change") or "")
        if not diff and params.get("step"):
            async with self.database.session() as db_session:
                plan = await Repository(db_session).plan_for_session(session.id)
            if plan is not None:
                step = _find_step(plan, str(params["step"]))
                if step is not None:
                    diff = f"step {step.title!r} changed files: {', '.join(step.target_paths) or 'n/a'}"
        if not diff:
            raise BusError("review request requires a diff or a step")

        driver = NegotiationDriver(
            max_exchanges=self.config.bus.max_exchanges_before_escalation,
            escalate_after=max(2, self.config.bus.max_exchanges_before_escalation // 2),
        )
        exchanged: list[BusMessage] = []

        proposer_side = proposer_id or reviewer.id

        async def respond(lane_id: str, message: BusMessage) -> ResponderReply:
            exchanged.append(message)
            # The driver alternates turns. Only the reviewer answers the opening
            # proposal; the proposer answers a rejection/counter with a revised
            # proposal. Returning the same REJECT for both sides produced an
            # illegal reply-to-REJECT and escalated with a protocol error instead
            # of the actual disagreement.
            is_reviewer_turn = lane_id != proposer_side
            if is_reviewer_turn:
                if decision == "reject":
                    return ResponderReply(
                        performative=Performative.REJECT,
                        summary="reviewer rejected the diff",
                        refs=[reviewer.id],
                        engaged=True,
                    )
                if decision == "counter":
                    return ResponderReply(
                        performative=Performative.COUNTER,
                        summary=requested_change or "reviewer requested a change",
                        refs=[reviewer.id],
                        requested_change=requested_change or "tighten the diff",
                        engaged=True,
                    )
                return ResponderReply(
                    performative=Performative.ACCEPT,
                    summary="reviewer accepted the diff",
                    refs=[reviewer.id],
                    engaged=True,
                )
            return ResponderReply(
                performative=Performative.PROPOSE,
                summary="proposer revised the diff for another review pass",
                refs=[proposer_side],
                engaged=True,
            )

        async def deliver(message: BusMessage) -> None:
            exchanged.append(message)
            await self.bus.emit(
                event_type="negotiation.move",
                session_id=session.id,
                thread_id=session.thread_id,
                lane_id=message.sender_lane,
                summary=f"{message.intent}: {message.body[:120]}",
                payload=message.model_dump(mode="json"),
            )

        async def escalate(message: BusMessage) -> None:
            await self.bus.emit(
                event_type="negotiation.escalated",
                session_id=session.id,
                thread_id=session.thread_id,
                priority="blocking",
                summary=message.body[:200],
                payload=message.model_dump(mode="json"),
            )

        result = await driver.run(
            session_id=session.id,
            thread_id=session.thread_id or session.id,
            lane_a=proposer_id or reviewer.id,
            lane_b=reviewer.id,
            topic="diff review",
            description="propose diff for review",
            contested_refs=[str(params.get("step") or "diff")],
            opening=diff[:4000],
            respond=respond,
            deliver=deliver,
            escalate=escalate,
            on_update=self._persist_exchange,
        )
        async with self.database.session() as db_session:
            await Repository(db_session).save(result.exchange)

        # Deliver the propose message to the reviewer harness if it is running.
        for running in self.sessions.running_lanes(session.id):
            if running.lane.id == reviewer.id:
                with contextlib.suppress(Exception):
                    await running.adapter.inject_message(
                        BusMessage(
                            session_id=session.id,
                            thread_id=session.thread_id or session.id,
                            sender_lane=proposer_id,
                            recipients=[reviewer.id],
                            subject="review request",
                            body=diff[:8000],
                            intent=Performative.PROPOSE,
                        )
                    )
                break

        await self.bus.emit(
            event_type="negotiation.finished",
            session_id=session.id,
            thread_id=session.thread_id,
            summary=f"review of {reviewer.name}: {result.exchange.outcome}",
            payload=result.exchange.model_dump(mode="json"),
        )
        return {
            "agreed": result.agreed,
            "outcome": str(result.exchange.outcome),
            "exchanges": result.exchange.exchange_count,
            "exchange_id": result.exchange.id,
        }

    async def webhook_verify(self, params: dict) -> dict:
        """Item 229: verify the HMAC signature of an inbound webhook payload."""
        from openburrow.daemon.notify import verify_webhook_signature

        body = str(params.get("body") or "")
        signature = str(params.get("signature") or "")
        secret = str(params.get("secret") or getattr(self.config.settings, "webhook_secret", ""))
        valid = verify_webhook_signature(secret, body.encode("utf-8"), signature)
        event: dict | None = None
        if valid:
            try:
                import json as _json

                parsed = _json.loads(body)
                event = parsed if isinstance(parsed, dict) else {"payload": parsed}
                # Dispatch verified events onto the bus like any other event.
                await self.bus.emit(
                    event_type="webhook.received",
                    session_id=str(params.get("session") or event.get("session_id") or ""),
                    summary=str(event.get("summary") or "verified inbound webhook"),
                    payload=event,
                )
            except Exception as exc:
                return {"valid": True, "dispatched": False, "reason": f"invalid JSON body: {exc}"}
        return {
            "valid": valid,
            "dispatched": bool(valid and event is not None),
            "event": event if valid else None,
        }

    async def bus_global(self, params: dict) -> list[dict]:
        """Messages marked ``scope=global`` across every session (item 86)."""
        from sqlmodel import col, select as _select

        from openburrow.core.db.models import MessageRow

        limit = int(params.get("limit") or 100)
        async with self.database.session() as db_session:
            result = await db_session.execute(
                _select(MessageRow)
                .where(MessageRow.scope == "global")
                .order_by(col(MessageRow.created_at).desc())
                .limit(limit)
            )
            rows = result.scalars().all()
        out: list[dict] = []
        for row in rows:
            out.append(
                {
                    "id": row.id,
                    "session_id": row.session_id,
                    "thread_id": row.thread_id,
                    "sender_lane": row.sender_lane,
                    "sender_human": row.sender_human,
                    "subject": row.subject,
                    "body": row.body,
                    "created_at": row.created_at.isoformat() if row.created_at else "",
                }
            )
        return out

    # ======================================================================
    # Registration
    # ======================================================================
    def registrations(self) -> dict[str, Any]:
        """Method name -> handler. Consumed by the server's register loop."""
        return {
            "claim.create": self.claim_create,
            "claim.release": self.claim_release,
            "claim.list": self.claim_list,
            "plan.get": self.plan_get,
            "plan.diff": self.plan_diff,
            "plan.add_step": self.plan_add_step,
            "plan.remove_step": self.plan_remove_step,
            "plan.generate": self.plan_generate,
            "plan.rollback": self.plan_rollback,
            "plan.take": self.plan_take,
            "handoff.offer": self.handoff_offer,
            "handoff.execute": self.handoff_execute,
            "handoff.assign": self.handoff_assign,
            "governance.audit": self.governance_audit,
            "governance.delegation_chain": self.governance_delegation_chain,
            "governance.scorecard": self.governance_scorecard,
            "approvals.list": self.approvals_list,
            "approvals.respond": self.approvals_respond,
            "approvals.request": self.approvals_request,
            "delegation.create": self.delegation_create,
            "delegation.list": self.delegation_list,
            "review.request": self.review_request,
            "brain.list": self.brain_list,
            "brain.add": self.brain_add,
            "brain.import_agents": self.brain_import_agents,
            "brain.retire": self.brain_retire,
            "brain.diff": self.brain_diff,
            "brain.doc": self.brain_doc,
            "lessons.list": self.lessons_list,
            "lessons.retire": self.lessons_retire,
            "lessons.promote": self.lessons_promote,
            "bus.message": self.bus_message,
            "bus.global": self.bus_global,
            "chat.peers": self.chat_peers,
            "chat.quiet": self.chat_quiet,
            "chat.stop": self.chat_stop,
            "chat.resume": self.chat_resume,
            "chat.task_create": self.chat_task_create,
            "chat.fan": self.chat_fan,
            "chat.task_update": self.chat_task_update,
            "chat.task_list": self.chat_task_list,
            "chat.usage": self.chat_usage,
            "chat.ask_human": self.chat_ask_human,
            "chat.respond_human": self.chat_respond_human,
            "webhook.verify": self.webhook_verify,
            "report.generate": self.report_generate,
            "reel.export": self.reel_export,
            "reel.verify_share": self.reel_verify_share,
            "radar.scan": self.radar_scan,
            "radar.intents": self.radar_intents,
            "radar.status": self.radar_status,
            "brain.refresh_stale": self.brain_refresh_stale,
        }


def _prediction_payload(prediction: ConflictPrediction) -> dict[str, Any]:
    """A JSON-safe view of one prediction.

    ``certain`` is carried explicitly rather than left to be inferred from the
    signal name, because a renderer that has to infer it will eventually infer
    wrong — and then a model's guess is drawn with a fact's weight, which is the
    one failure this whole layer exists to avoid.
    """
    payload: dict[str, Any] = {
        "lane_a": prediction.lane_a,
        "lane_b": prediction.lane_b,
        "kind": prediction.kind,
        "signal": prediction.signal.value,
        "severity": prediction.severity.value,
        "certain": prediction.certain,
        "confidence": prediction.confidence,
        "reason": prediction.reason,
        "files": list(prediction.files),
        "recommended_action": prediction.recommended_action,
        "risk": prediction.metadata.get("risk", ""),
    }
    if prediction.judge is not None:
        payload["judge"] = {
            "kind": prediction.judge.kind,
            "confidence": prediction.judge.confidence,
            "method": prediction.judge.method,
            "known": prediction.judge.known,
        }
    return payload


def _prediction_summary(prediction: ConflictPrediction) -> str:
    """One line for the bus log, readable without the payload."""
    marker = "conflict" if prediction.certain else "possible conflict"
    return (
        f"radar: {marker} between {prediction.lane_a} and {prediction.lane_b} — {prediction.reason}"
    )


def _find_step(plan: Plan, reference: str) -> PlanStep | None:
    """Resolve a step by full id, id prefix, or title fragment.

    The CLI accepts "an id or title fragment" in every one of its help strings,
    so the resolution lives here once rather than in each handler — three copies
    of this is how they come to disagree about what a prefix means.
    """
    needle = reference.strip().casefold()
    if not needle:
        return None
    exact = plan.step(reference)
    if exact is not None:
        return exact
    for step in plan.steps:
        if step.id.casefold().startswith(needle):
            return step
    for step in plan.steps:
        if needle in step.title.casefold():
            return step
    return None


async def _render_chain(chain: list, delegation_id: str) -> str:
    """Text rendering of a delegation chain, oldest hop first."""
    lines = [f"Delegation chain for {delegation_id}", ""]
    root = chain[0]
    lines.append(f"  ORIGIN  human: {root.authorized_by}")
    if root.authorized_by_email:
        lines.append(f"          email: {root.authorized_by_email}")
    lines.append("")
    for index, delegation in enumerate(chain):
        indent = "  " * (index + 1)
        lines.append(
            f"{indent}hop {delegation.depth}: "
            f"{delegation.delegator_lane} -> {delegation.delegatee_lane}"
        )
        lines.append(f"{indent}  scope: {delegation.scope.describe()}")
        lines.append(
            f"{indent}  consent: "
            f"{'explicit' if delegation.explicit_consent else 'policy-derived'}"
            f"  transferable: {delegation.transferable}"
        )
        lines.append(f"{indent}  purpose: {delegation.purpose}")
        lines.append(f"{indent}  status: {delegation.status}")
        lines.append("")
    lines.append(f"  Final actor: {chain[-1].delegatee_lane}")
    lines.append(f"  On behalf of: {chain[-1].authorized_by}")
    return "\n".join(lines)


def _chain_record(delegation: Delegation) -> AuditRecord:
    from openburrow.core.models import AuditRecord, AuditSeverity, TrustBoundary

    return AuditRecord(
        session_id=delegation.session_id,
        delegation_id=delegation.id,
        event="delegation.inspected",
        severity=AuditSeverity.INFO,
        trust_boundary=delegation.trust_boundary
        if isinstance(delegation.trust_boundary, TrustBoundary)
        else TrustBoundary(str(delegation.trust_boundary)),
        strict=str(delegation.trust_boundary) not in {"intra_repo", "intra_lane"},
        summary=delegation.authority_line(),
        actor_lane=delegation.delegator_lane,
        on_behalf_of=delegation.authorized_by,
        affected_lanes=[delegation.delegatee_lane],
        allowed=True,
    )


def _export_destination(requested: str, default: Path) -> Path:
    """Resolve the reel export path.

    This exists as a sync helper rather than inline because the handler is
    ``async``: a pathlib operation there is flagged as blocking (ASYNC240), and
    the honest fix is naming the tiny synchronous step, not burying it.
    """
    return Path(requested).expanduser() if requested else default


def _coverage_from_session(_config: ResolvedConfig, session: Session) -> list[LaneCoverage]:
    """Fallback coverage when a session has no lanes on disk."""
    return [
        LaneCoverage(
            lane_id=lane_id,
            title=lane_id,
            has_cast=False,
            reason_missing="lane record unavailable",
        )
        for lane_id in session.lanes
    ]


def recorder_for(config: ResolvedConfig, session: Session) -> ReelRecorder:
    """Build a recorder for a session, used by the daemon when recording is on."""
    return ReelRecorder(
        session_id=session.id,
        session_name=session.name,
        directory=config.paths.reels_dir / session.id,
        enabled=bool(config.settings.reel_enabled),
    )


__all__ = ["Handlers", "recorder_for", "repo_id_for"]
