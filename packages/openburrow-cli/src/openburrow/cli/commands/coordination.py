"""Coordination commands: claims, handoffs, and the plan.

These are the commands that make two agents working on one repo not collide.
The vocabulary is deliberately small:

``take``    claim an unowned plan step — first claim wins, no negotiation
``claim``   claim a file or path glob, advisory, visible to every lane
``release`` give a claim back
``offer``   request a step someone else already owns — opens a negotiation
``handoff`` deliberate reassignment mid-flight, with a payload

The split between ``take`` and ``offer`` is the important one. An unowned step
is uncontested, so claiming it needs no ceremony. An owned step is contested, so
transferring it goes through ACP performatives rather than being grabbed.
"""

from __future__ import annotations

import asyncio
from typing import Annotated

import typer

from openburrow.cli.context import CliContext, short_id, truncate
from openburrow.cli.output import (
    console,
    emit,
    failure,
    info,
    print_kv,
    section,
    state,
    success,
    table,
    warn,
)
from openburrow.daemon.ipc import IpcClient

app = typer.Typer(help="Claims, handoffs, and plan coordination.", no_args_is_help=True)
plan_app = typer.Typer(help="Inspect and edit the session plan.", no_args_is_help=True)
app.add_typer(plan_app, name="plan")


# ---------------------------------------------------------------------------
# Claims
# ---------------------------------------------------------------------------
@app.command("take")
def take(
    ctx: typer.Context,
    step: Annotated[str, typer.Argument(help="Plan step id or title fragment.")],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    lane: Annotated[str, typer.Option("--lane", "-l", help="Lane claiming the step.")] = "",
) -> None:
    """Claim an unowned plan step.

    First claim wins and there is no voting. Determinism beats fairness: an
    ambiguous owner is worse than a slightly suboptimal one.
    """
    context: CliContext = ctx.obj
    data = _claim_step(context, session, lane, step, kind="step")
    emit(context, data, human_renderer=lambda d: success(d["message"]))


@app.command("claim")
def claim(
    ctx: typer.Context,
    resource: Annotated[str, typer.Argument(help="File path or glob to claim.")],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    lane: Annotated[str, typer.Option("--lane", "-l", help="Lane claiming the resource.")] = "",
    intent: Annotated[str, typer.Option("--intent", "-i", help="Why you want it.")] = "",
    ttl: Annotated[int, typer.Option("--ttl", help="Seconds until the claim expires.")] = 1800,
    force: Annotated[
        bool, typer.Option("--force", help="Admin override: take the claim from its holder.")
    ] = False,
    reason: Annotated[str, typer.Option("--reason", help="Why the force was necessary.")] = "",
) -> None:
    """Claim a file or path glob.

    Claims are **advisory**: they do not block a write, they make the intent
    visible so another lane can react. Hard locks across heterogeneous harnesses
    would deadlock the moment one crashed, which is the failure this design
    deliberately avoids.

    ``--force`` is the admin override (item 102): the holder's claim is released
    and recorded as overridden, on the bus, under your name. It exists for the
    case where the holder is gone; using it to win a contested claim is visible
    to every teammate.
    """
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)

    data = asyncio.run(
        client.call(
            "claim.create",
            session=session_id,
            lane=lane,
            resource=resource,
            intent=intent,
            ttl_seconds=ttl,
            force=force,
            reason=reason,
            by=(context.config().settings.governance_human_id if force else ""),
        )
    )

    def render(result: dict) -> None:
        if result.get("forced"):
            warn(f"force-claimed {resource} (was held by {result.get('previous_holder')})")
            return
        if result.get("conflict"):
            warn(f"'{resource}' is already claimed by {result.get('conflict_lane')}")
            if result.get("conflict_intent"):
                info(f"their stated intent: {result['conflict_intent']}")
            info("Use `burrow offer` to negotiate a transfer rather than overriding.")
        else:
            success(f"claimed {resource}")
            if result.get("claim_id"):
                info(f"claim {short_id(str(result['claim_id']))}")

    emit(context, data, human_renderer=render)


@app.command("release")
def release(
    ctx: typer.Context,
    resource: Annotated[str, typer.Argument(help="File path or glob to release.")],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    reason: Annotated[str, typer.Option("--reason", help="Why it is being released.")] = "released",
) -> None:
    """Release a claim so another lane can take it."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    data = asyncio.run(
        client.call("claim.release", session=session_id, resource=resource, reason=reason)
    )
    emit(
        context,
        data,
        human_renderer=lambda d: (
            success(f"released {resource}")
            if d.get("released")
            else failure(f"no active claim on {resource}")
        ),
    )


@app.command("claims")
def list_claims(
    ctx: typer.Context,
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
) -> None:
    """List active claims in a session."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    claims = asyncio.run(client.call("claim.list", session=session_id))

    def render(data: list[dict]) -> None:
        table(
            ["resource", "kind", "lane", "owner", "ttl", "intent"],
            [
                [
                    truncate(str(c.get("resource", "")), 40),
                    c.get("kind"),
                    short_id(str(c.get("lane_id", "")), 10),
                    c.get("owner"),
                    f"{int(c.get('ttl_seconds') or 0)}s" if c.get("ttl_seconds") else "—",
                    truncate(str(c.get("intent", "")), 30),
                ]
                for c in data
            ],
        )

    emit(context, claims, human_renderer=render)


@app.command("offer")
def offer(
    ctx: typer.Context,
    step: Annotated[str, typer.Argument(help="Plan step id or title fragment.")],
    teammate: Annotated[str, typer.Argument(help="Lane to offer the step to.")],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    from_lane: Annotated[str, typer.Option("--from", help="Lane currently owning it.")] = "",
    note: Annotated[str, typer.Option("--note", help="Why the transfer makes sense.")] = "",
) -> None:
    """Request a transfer of an already-owned step.

    This opens a real ACP exchange — ``propose`` to the owning lane, which
    answers ``accept``, ``reject``, or ``counter``. It does not force the
    transfer, because forcing one would make the ownership model meaningless.
    """
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)

    data = asyncio.run(
        client.call(
            "handoff.offer",
            session=session_id,
            step=step,
            to_lane=teammate,
            from_lane=from_lane,
            note=note,
        )
    )

    def render(result: dict) -> None:
        if result.get("agreed"):
            success(f"{teammate} accepted the transfer of '{step}'")
        elif result.get("escalated"):
            warn("the exchange did not converge — escalated to a human")
            info("Check `burrow approvals list` or the session feed.")
        else:
            warn(f"{teammate} declined: {result.get('reason', 'no reason given')}")
        if result.get("exchanges"):
            info(f"{result['exchanges']} performative(s) exchanged")

    emit(context, data, human_renderer=render)


@app.command("handoff")
def handoff(
    ctx: typer.Context,
    step: Annotated[str, typer.Argument(help="Plan step id or title fragment.")],
    to_lane: Annotated[str, typer.Argument(help="Lane taking over.")],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    reason: Annotated[str, typer.Option("--reason", help="Why the handoff is happening.")] = "",
    force: Annotated[
        bool, typer.Option("--force", help="Admin override, skips negotiation.")
    ] = False,
) -> None:
    """Reassign a step deliberately, mid-flight.

    The handoff payload carries branch state, plan status, fresh lesson context,
    and the relevant A2A history — so the receiving lane starts informed rather
    than re-deriving what the previous one already knew.
    """
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)

    if force and not context.assume_yes and not context.is_json:
        warn("--force bypasses the negotiation and is recorded in the audit log")
        typer.confirm("Proceed with a forced handoff?", abort=True)

    data = asyncio.run(
        client.call(
            "handoff.execute",
            session=session_id,
            step=step,
            to_lane=to_lane,
            reason=reason,
            force=force,
        )
    )

    def render(result: dict) -> None:
        success(f"step '{step}' handed to {to_lane}")
        print_kv(
            {
                "payload": ", ".join(result.get("payload_keys") or []) or "—",
                "lessons included": result.get("lessons", 0),
                "history messages": result.get("history", 0),
                "forced": result.get("forced", False),
            }
        )

    emit(context, data, human_renderer=render)


@app.command("handoff-assign")
def handoff_assign(
    ctx: typer.Context,
    step: Annotated[str, typer.Argument(help="Plan step id or title fragment.")],
    teammate: Annotated[
        str, typer.Argument(help="Teammate's subject (email or handle) — no harness needed.")
    ],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    reason: Annotated[str, typer.Option("--reason", help="Why the work is being reassigned.")] = "",
) -> None:
    """Assign a step to a teammate with no harness (item 100).

    Ownership moves to a person and any live A2A task for the step is
    cancelled, so no agent picks it up. Notifying the teammate is the
    notifier's job — `burrow hook` or a channel webhook — not this command's.
    """
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    data = asyncio.run(
        client.call(
            "handoff.assign",
            session=session_id,
            step=step,
            teammate=teammate,
            reason=reason,
        )
    )

    def render(result: dict) -> None:
        success(f"step '{step}' assigned to {result.get('assigned_to', teammate)}")
        print_kv(
            {
                "from": result.get("from_lane") or "unowned",
                "agent task cancelled": result.get("task_cancelled", False),
            }
        )

    emit(context, data, human_renderer=render)


# ---------------------------------------------------------------------------
# Plan
# ---------------------------------------------------------------------------
@plan_app.command("show")
def plan_show(
    ctx: typer.Context,
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
) -> None:
    """Show the session plan as a dependency graph."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    plan = asyncio.run(client.call("plan.get", session=session_id))

    if not plan:
        info("no plan for this session yet")
        return

    def render(data: dict) -> None:
        section(f"{data.get('title') or 'plan'}  (v{data.get('version', 1)})")
        console.print(
            f"  [dim]{len(data.get('steps', []))} steps · "
            f"{data.get('progress', 0) * 100:.0f}% complete[/dim]\n"
        )
        table(
            ["", "step", "status", "owner", "deps", "paths"],
            [
                [
                    "→"
                    if step.get("status") in {"pending"} and not step.get("owner_lane")
                    else " ",
                    truncate(str(step.get("title", "")), 40),
                    state(step.get("status")),
                    short_id(str(step.get("owner_lane") or ""), 10),
                    len(step.get("depends_on") or []),
                    truncate(", ".join(step.get("target_paths") or []) or "—", 30),
                ]
                for step in data.get("steps", [])
            ],
            caption="→ marks a step that is ready to take.",
        )

    emit(context, plan, human_renderer=render)


@plan_app.command("edit")
def plan_edit(
    ctx: typer.Context,
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    add: Annotated[str, typer.Option("--add", help="Add a step with this title.")] = "",
    depends_on: Annotated[str, typer.Option("--depends-on", help="Comma-separated step ids.")] = "",
    remove: Annotated[str, typer.Option("--remove", help="Remove a step by id.")] = "",
    parent: Annotated[str, typer.Option("--parent", help="Parent step id for a sub-step.")] = "",
    assignee: Annotated[str, typer.Option("--assignee", help="Lane to assign the step to.")] = "",
    rollback: Annotated[int, typer.Option("--rollback", help="Restore this plan version.")] = 0,
) -> None:
    """Edit the plan directly, as a human.

    Human edits bypass the LLM-generated plan entirely and are recorded as such
    — ``source: human`` on the plan — so it is always clear where a step came
    from.
    """
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)

    if rollback:
        data = asyncio.run(client.call("plan.rollback", session=session_id, version=rollback))
        emit(
            context,
            data,
            human_renderer=lambda d: success(f"rolled back to plan version {d.get('version')}"),
        )
        return

    if add:
        data = asyncio.run(
            client.call(
                "plan.add_step",
                session=session_id,
                title=add,
                depends_on=[d.strip() for d in depends_on.split(",") if d.strip()],
                parent_step_id=parent,
                assignee_lane=assignee,
            )
        )
        emit(
            context,
            data,
            human_renderer=lambda d: success(f"added step {short_id(str(d.get('id', '')))}"),
        )
        return

    if remove:
        data = asyncio.run(client.call("plan.remove_step", session=session_id, step=remove))
        emit(
            context,
            data,
            human_renderer=lambda d: (
                success("step removed") if d.get("removed") else failure("step not found")
            ),
        )
        return

    warn("nothing to do — pass --add or --remove")
    raise typer.Exit(code=1)


@plan_app.command("generate")
def plan_generate(
    ctx: typer.Context,
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    description: Annotated[
        str, typer.Option("--description", "-d", help="Task description to plan from.")
    ] = "",
    force: Annotated[
        bool,
        typer.Option("--force", help="Add generated steps even when a plan already exists."),
    ] = False,
) -> None:
    """Generate a fallback plan with the configured LLM (item 120).

    Used when the harness produced no plan of its own. The result carries the
    planner's honesty fields: a refused or unavailable run says so explicitly
    rather than pretending the task needs no plan.
    """
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    data = asyncio.run(
        client.call(
            "plan.generate",
            session=session_id,
            description=description,
            force=force,
        )
    )

    def render(d: dict) -> None:
        if not d.get("generated"):
            warn(f"not generated: {d.get('reason') or d.get('note') or 'unknown reason'}")
            return
        steps = d.get("steps") or []
        success(f"generated {len(steps)} step(s)")
        for index, step in enumerate(steps):
            deps = step.get("depends_on") or []
            dep_note = f"  [dim]after {len(deps)}[/dim]" if deps else ""
            console.print(f"  {index}. {step.get('title', '')}{dep_note}")
        if d.get("note"):
            console.print(f"  [dim]{d['note']}[/dim]")

    emit(context, data, human_renderer=render)


@plan_app.command("diff")
def plan_diff(
    ctx: typer.Context,
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    version: Annotated[
        int, typer.Option("--version", help="Compare against this plan version.")
    ] = 1,
) -> None:
    """Show what changed in the plan since a prior version."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    data = asyncio.run(client.call("plan.diff", session=session_id, version=version))

    def render(result: dict) -> None:
        section(f"plan diff vs v{version}")
        for key, style in (("added", "green"), ("removed", "red"), ("changed", "yellow")):
            items = result.get(key) or []
            console.print(f"  [{style}]{key}:[/{style}] {len(items)}")
            for item in items[:10]:
                console.print(f"    [dim]{item}[/dim]")

    emit(context, data, human_renderer=render)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def _claim_step(context: CliContext, session: str, lane: str, step: str, *, kind: str) -> dict:
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    data = asyncio.run(
        client.call("plan.take", session=session_id, lane=lane, step=step, kind=kind)
    )
    if isinstance(data, dict) and "message" not in data:
        data = {**data, "message": f"claimed '{step}'"}
    return data


def _latest_session(client: IpcClient) -> str:
    sessions = asyncio.run(client.call("session.list", open_only=True))
    if not sessions:
        failure("no open sessions")
        raise typer.Exit(code=1)
    return str(sessions[0]["id"])


# ---------------------------------------------------------------------------
# burrow coordination delegate / review
# ---------------------------------------------------------------------------
@app.command("delegate")
def delegate(
    ctx: typer.Context,
    to_lane: Annotated[str, typer.Argument(help="Lane that receives the delegated task.")],
    instruction: Annotated[str, typer.Argument(help="What the delegatee should do.")],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    from_lane: Annotated[
        str, typer.Option("--from", help="Delegating lane (defaults to first).")
    ] = "",
    scope: Annotated[
        str, typer.Option("--scope", help="Comma-separated capabilities, e.g. read:src/**,inform:*")
    ] = "",
    purpose: Annotated[str, typer.Option("--purpose", help="Why the delegation exists.")] = "",
    parent: Annotated[str, typer.Option("--parent", help="Parent delegation id.")] = "",
    transferable: Annotated[
        bool, typer.Option("--transferable", help="Allow re-delegation.")
    ] = False,
    authorized_by: Annotated[str, typer.Option("--by", help="Human authorizing it.")] = "",
) -> None:
    """Delegate a task with an explicit, bounded authority scope (items 43/180)."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    from_id = from_lane
    if not from_id:
        lanes = asyncio.run(client.call("lane.status", session=session_id))
        if not lanes:
            failure("no running lanes to delegate from")
            raise typer.Exit(code=1)
        from_id = str(lanes[0].get("name") or lanes[0].get("id") or "")
    data = asyncio.run(
        client.call(
            "delegation.create",
            session=session_id,
            from_lane=from_id,
            to_lane=to_lane,
            instruction=instruction,
            scope=[x.strip() for x in scope.split(",") if x.strip()],
            purpose=purpose,
            parent_delegation=parent,
            transferable=transferable,
            authorized_by=authorized_by,
        )
    )
    emit(
        context,
        data,
        human_renderer=lambda d: (
            success(f"delegated task {d.get('task_id')} ({d.get('delegation_id')})")
            if d.get("allowed")
            else failure(f"delegation refused: {d.get('reason', '')}")
        ),
    )


@app.command("review")
def review(
    ctx: typer.Context,
    reviewer: Annotated[str, typer.Argument(help="Reviewing lane id or name.")],
    session: Annotated[str, typer.Option("--session", "-s", help="Session id or name.")] = "",
    diff: Annotated[str, typer.Option("--diff", help="Diff or proposal text to review.")] = "",
    step: Annotated[str, typer.Option("--step", help="Plan step whose diff is reviewed.")] = "",
    from_lane: Annotated[str, typer.Option("--from", help="Proposing lane.")] = "",
    decision: Annotated[str, typer.Option("--decision", help="accept|reject|counter.")] = "accept",
    requested_change: Annotated[
        str, typer.Option("--requested-change", help="Feedback when decision=counter.")
    ] = "",
) -> None:
    """Review a diff with an ACP propose/accept/reject/counter exchange (item 44)."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session_id = session or _latest_session(client)
    data = asyncio.run(
        client.call(
            "review.request",
            session=session_id,
            reviewer=reviewer,
            from_lane=from_lane,
            diff=diff,
            step=step,
            decision=decision,
            requested_change=requested_change,
        )
    )
    emit(
        context,
        data,
        human_renderer=lambda d: success(f"review outcome: {d.get('outcome')}"),
    )


__all__ = ["app", "plan_app"]
