"""``burrow chat``: the room, from a terminal.

The same room the dashboard's Chat page shows and agents reach through their
MCP chat tools: one ``bus.message`` call, so a line typed here, in the browser,
or by an agent is the same event and reaches the same people. Rejected: a
separate CLI-only channel, which is how the CLI and the dashboard drifted.
"""

from __future__ import annotations

import asyncio
import os
import time
from typing import Annotated, Any

import typer

from openburrow.cli.commands.session import _latest_session
from openburrow.cli.context import CliContext
from openburrow.cli.output import emit, info, success, warn

app = typer.Typer(help="Talk in the room: humans and agents, one chat.", no_args_is_help=True)

SessionOpt = Annotated[
    str, typer.Option("--session", "-s", help="Session id or name (default: newest open).")
]


@app.command("post")
def post(
    ctx: typer.Context,
    text: Annotated[str, typer.Argument(help="The message. @name addresses someone.")],
    session: SessionOpt = "",
    to: Annotated[list[str], typer.Option("--to", help="Lane name to address; repeatable.")] = [],  # noqa: B006
    as_lane: Annotated[
        str,
        typer.Option(
            "--as-lane",
            help="Post as a lane (for harnesses without MCP). Defaults to $OPENBURROW_LANE_ID.",
        ),
    ] = "",
) -> None:
    """Post to the room. A human message with no @ goes to every agent."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    lane = as_lane or os.environ.get("OPENBURROW_LANE_ID", "")
    session = session or os.environ.get("OPENBURROW_SESSION_ID", "") or _latest_session(client)
    data: dict[str, Any] = asyncio.run(
        client.call("bus.message", session=session, body=text, recipients=to, lane=lane)
    )

    def render(d: dict[str, Any]) -> None:
        if d.get("held"):
            warn(f"posted, not delivered: {d['held']}")
        elif d.get("delivered_to"):
            success("delivered to " + ", ".join(d["delivered_to"]))
        else:
            info("posted to the room (no agent was addressed)")

    emit(context, data, human_renderer=render)


@app.command("read")
def read(
    ctx: typer.Context,
    session: SessionOpt = "",
    limit: Annotated[int, typer.Option("--limit", "-n", help="How many messages.")] = 30,
    follow: Annotated[bool, typer.Option("--follow", "-f", help="Keep printing new ones.")] = False,
) -> None:
    """Show the room's messages, oldest first."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or _latest_session(client)
    since = 0
    first = True
    while True:
        events: list[dict[str, Any]] = asyncio.run(
            client.call("bus.tail", session=session, since_seq=since, limit=1000)
        )
        chat = [e for e in events if e.get("event_type") == "bus.message.sent"]
        if first:
            chat = chat[-limit:]
        for event in chat:
            typer.echo(str(event.get("summary") or ""))
        if events:
            since = max(int(e.get("seq") or 0) for e in events)
        if first and not chat:
            info("no messages yet")
        first = False
        if not follow:
            return
        time.sleep(1.5)


@app.command("peers")
def peers(
    ctx: typer.Context,
    session: SessionOpt = "",
) -> None:
    """List everyone in the room, including remote peers when relayed."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or os.environ.get("OPENBURROW_SESSION_ID", "") or _latest_session(client)
    data = asyncio.run(client.call("chat.peers", session=session))

    def render(payload: dict[str, Any]) -> None:
        rows = payload.get("peers") or []
        if not rows:
            info("nobody in the room yet")
            return
        for row in rows:
            here = "local" if row.get("local") else f"remote · {row.get('machine')}"
            typer.echo(
                f"{row.get('identity')}  {row.get('harness')}  {row.get('status')}  "
                f"{row.get('presence')}  {here}"
            )

    emit(context, data, human_renderer=render)


@app.command("tasks")
def tasks(ctx: typer.Context, session: SessionOpt = "") -> None:
    """Show the shared room task list."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or os.environ.get("OPENBURROW_SESSION_ID", "") or _latest_session(client)
    data = asyncio.run(client.call("chat.task_list", session=session))

    def render(rows: list[dict[str, Any]]) -> None:
        if not rows:
            info("no shared tasks yet")
            return
        for row in rows:
            typer.echo(
                f"{row.get('id')}  [{row.get('status')}]  {row.get('title')}  "
                f"({row.get('assignee') or 'unassigned'})"
            )

    emit(context, data, human_renderer=render)


async def fan_out(client: Any, session: str, task: str, to: list[str]) -> dict[str, Any]:
    """Fan ``task`` out through the daemon's ``chat.fan``; shared by CLI and TUI."""
    result: dict[str, Any] = await client.call("chat.fan", session=session, task=task, to=to)
    return result


@app.command("fan")
def fan(
    ctx: typer.Context,
    task: Annotated[str, typer.Argument(help="What every agent should attempt.")],
    to: Annotated[
        list[str] | None,
        typer.Option("--to", help="Agent names or groups; repeatable. Default: everyone."),
    ] = None,
    session: SessionOpt = "",
) -> None:
    """Give one task to several agents to attempt separately, then compare."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or os.environ.get("OPENBURROW_SESSION_ID", "") or _latest_session(client)
    data = asyncio.run(fan_out(client, session, task, [t.lstrip("@") for t in to or []]))

    def render(result: dict[str, Any]) -> None:
        if not result["agents"]:
            warn("no agent in the room matches; see `burrow chat peers`")
        else:
            success(f"fanned out to {', '.join(result['agents'])}")

    emit(context, data, human_renderer=render)


@app.command("task-add")
def task_add(
    ctx: typer.Context,
    title: Annotated[str, typer.Argument(help="Task title.")],
    session: SessionOpt = "",
    description: Annotated[str, typer.Option("--description", "-d")] = "",
    assignee: Annotated[str, typer.Option("--assignee", "-a")] = "",
) -> None:
    """Add a task to the shared room list."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or os.environ.get("OPENBURROW_SESSION_ID", "") or _latest_session(client)
    data = asyncio.run(
        client.call(
            "chat.task_create",
            session=session,
            title=title,
            description=description,
            assignee=assignee,
        )
    )
    emit(
        context,
        data,
        human_renderer=lambda row: success(f"added {row.get('id')}: {row.get('title')}"),
    )


@app.command("task-update")
def task_update(
    ctx: typer.Context,
    task: Annotated[str, typer.Argument(help="Task id.")],
    session: SessionOpt = "",
    action: Annotated[str, typer.Option("--action", help="claim, complete, reopen or remove")] = "",
    status: Annotated[str, typer.Option("--status")] = "",
    assignee: Annotated[str, typer.Option("--assignee")] = "",
) -> None:
    """Claim, complete or edit a shared room task."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or os.environ.get("OPENBURROW_SESSION_ID", "") or _latest_session(client)
    data = asyncio.run(
        client.call(
            "chat.task_update",
            session=session,
            task=task,
            action=action,
            status=status,
            assignee=assignee,
            by=os.environ.get("OPENBURROW_GOVERNANCE_HUMAN_ID", "") or "human",
        )
    )
    emit(
        context,
        data,
        human_renderer=lambda row: success(
            f"{row.get('id')} [{row.get('status')}] {row.get('title')}"
            if not row.get("removed")
            else f"removed {task}"
        ),
    )


@app.command("stop")
def stop(ctx: typer.Context, session: SessionOpt = "") -> None:
    """Stop agent-to-agent conversation until a human posts or resumes."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or _latest_session(client)
    data = asyncio.run(client.call("chat.stop", session=session))
    emit(context, data, human_renderer=lambda d: warn(str(d.get("reason") or "stopped")))


@app.command("resume")
def resume(ctx: typer.Context, session: SessionOpt = "") -> None:
    """Resume a stopped room conversation."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or _latest_session(client)
    data = asyncio.run(client.call("chat.resume", session=session))
    emit(context, data, human_renderer=lambda _: success("conversation resumed"))


@app.command("quiet")
def quiet(
    ctx: typer.Context,
    lane: Annotated[str, typer.Argument(help="Lane name or id.")],
    session: SessionOpt = "",
    off: Annotated[bool, typer.Option("--off", help="Let the lane listen again.")] = False,
) -> None:
    """Set a lane quiet (no automatic delivery) or clear it."""
    context: CliContext = ctx.obj
    client = asyncio.run(context.require_daemon())
    session = session or _latest_session(client)
    data = asyncio.run(client.call("chat.quiet", session=session, lane=lane, quiet=not off))
    emit(
        context,
        data,
        human_renderer=lambda d: success(
            f"{d.get('identity')} is {'quiet' if d.get('quiet') else 'listening'}"
        ),
    )
