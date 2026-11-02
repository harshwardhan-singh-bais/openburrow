"""``burrow mcp``: put an IDE or chat client's agent in the room through MCP.

Sidebar agents (Cursor, Copilot Chat, Cline, Kilo, Windsurf, Antigravity...)
have no terminal for the daemon to type into, so they join by running the
burrow MCP server themselves. ``install`` writes that server into the client's
own config; ``show`` prints the entry for any client not in the table.
"""

from __future__ import annotations

import json
from typing import Annotated

import typer

from openburrow.cli.context import CliContext
from openburrow.cli.output import emit, success, warn

app = typer.Typer(help="Join IDE and chat-client agents to the room via MCP.", no_args_is_help=True)


@app.command("list")
def list_clients(ctx: typer.Context) -> None:
    """Clients `burrow mcp install` knows how to configure."""
    from openburrow.adapters.room import IDE_CLIENTS

    rows = [
        {"client": name, "scope": base, "file": rel} for name, (base, rel, _) in IDE_CLIENTS.items()
    ]
    emit(
        ctx.obj,
        rows,
        human_renderer=lambda items: typer.echo(
            "\n".join(f"{r['client']:<12} {r['scope']:<7} {r['file']}" for r in items)
        ),
    )


@app.command("install")
def install(
    ctx: typer.Context,
    client: Annotated[
        str, typer.Argument(help="cursor, vscode, cline, kilo, windsurf… (see `list`)")
    ],
) -> None:
    """Add the burrow server to CLIENT's MCP config. Its other servers are kept."""
    from openburrow.adapters.room import IDE_CLIENTS, install_ide_config

    context: CliContext = ctx.obj
    if client not in IDE_CLIENTS:
        warn(f"unknown client {client!r}; use `burrow mcp show {client}` and paste it in")
        raise typer.Exit(code=1)
    path = install_ide_config(client, context.repo_root_path())
    emit(
        context,
        {"client": client, "path": str(path)},
        human_renderer=lambda _: success(f"{client}: burrow added to {path}. Restart its agent."),
    )


@app.command("show")
def show(
    ctx: typer.Context,
    client: Annotated[str, typer.Argument(help="Name the agent shows up as in the room.")] = "ide",
) -> None:
    """Print the MCP server entry, for clients `install` does not know."""
    from openburrow.adapters.room import ide_server_spec

    context: CliContext = ctx.obj
    entry = {"mcpServers": {"burrow": ide_server_spec(client, context.repo_root_path())}}
    emit(context, entry, human_renderer=lambda data: typer.echo(json.dumps(data, indent=2)))
