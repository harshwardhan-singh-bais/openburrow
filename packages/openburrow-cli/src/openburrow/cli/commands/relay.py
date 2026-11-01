"""``burrow relay``: join a room on another machine's relay.

The relay already owns rooms, invites, tokens and authentication. This command
is the missing client half: redeem an invite, save the room membership beside the
runtime state (mode 0600), and let the next daemon start pick it up. It never
needs a running daemon, so joining works before anything local is started.
"""

from __future__ import annotations

import contextlib
import json
import os
import stat
from pathlib import Path
from typing import Annotated, Any

import typer

from openburrow.cli.context import CliContext
from openburrow.cli.output import emit, info, success, warn

app = typer.Typer(help="Join and invite people to a relay room.", no_args_is_help=True)


def _http_base(url: str) -> str:
    base = url.strip().rstrip("/")
    if base.endswith("/ws"):
        base = base[: -len("/ws")]
    if base.startswith("ws://"):
        return "http://" + base[len("ws://") :]
    if base.startswith("wss://"):
        return "https://" + base[len("wss://") :]
    return base


def _ws_base(base: str) -> str:
    if base.startswith("https://"):
        return "wss://" + base[len("https://") :]
    if base.startswith("http://"):
        return "ws://" + base[len("http://") :]
    return base


def _relay_file(context: CliContext) -> Path:
    return context.paths.runtime_dir / "relay.json"


def _read_saved(context: CliContext) -> dict[str, Any]:
    path = _relay_file(context)
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_saved(context: CliContext, data: dict[str, Any]) -> Path:
    path = _relay_file(context)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    with contextlib.suppress(OSError):
        path.chmod(stat.S_IRUSR | stat.S_IWUSR)
    return path


@app.command("join")
def join(
    ctx: typer.Context,
    invite: Annotated[str, typer.Option("--invite", "-i", help="Invite token from a room owner.")],
    url: Annotated[
        str,
        typer.Option("--url", "-u", help="Relay base URL, e.g. https://relay.example.com"),
    ] = "",
    subject: Annotated[
        str,
        typer.Option("--subject", help="Your stable identity in the room (e.g. riya)."),
    ] = "",
    name: Annotated[str, typer.Option("--name", help="Display name.")] = "",
    ledger_ref: Annotated[str, typer.Option("--ledger-ref", help="Delegation ledger id.")] = "",
) -> None:
    """Redeem an invite and save this machine's room membership."""
    import httpx

    context: CliContext = ctx.obj
    saved = _read_saved(context)
    base = _http_base(
        url or str(saved.get("http_url") or "") or os.environ.get("OPENBURROW_RELAY_HTTP_URL", "")
    )
    if not base:
        warn("pass --url (or set OPENBURROW_RELAY_URL) so I know which relay to join")
        raise typer.Exit(code=2)
    identity = (
        subject
        or os.environ.get("OPENBURROW_RELAY_OWNER", "")
        or os.environ.get("USERNAME", os.environ.get("USER", "member"))
    )
    try:
        response = httpx.post(
            f"{base}/auth/token",
            json={
                "invite": invite,
                "subject": identity,
                "display_name": name or identity,
                "ledger_ref": ledger_ref,
            },
            timeout=15.0,
        )
    except httpx.HTTPError as exc:
        warn(f"could not reach relay at {base}: {exc}")
        raise typer.Exit(code=1) from exc
    if response.status_code >= 400:
        warn(f"relay refused the invite ({response.status_code}): {response.text[:300]}")
        raise typer.Exit(code=1)
    payload = response.json()
    room = payload.get("room") or {}
    data = {
        "url": _ws_base(base),
        "http_url": base,
        "token": payload.get("token") or "",
        "room": str(room.get("id") or ""),
        "repo_slug": str(room.get("repo_slug") or ""),
        "room_name": str(room.get("name") or ""),
        "subject": identity,
        "display_name": name or identity,
        "role": str((payload.get("member") or {}).get("role") or ""),
        "expires_at": payload.get("expires_at"),
    }
    path = _write_saved(context, data)

    def render(row: dict[str, Any]) -> None:
        success(
            f"joined room {row['room']} ({row.get('repo_slug') or row.get('room_name')}) as {row['subject']}"
        )
        info(f"saved membership to {path}; start `burrow daemon start` next")
        info(
            f"room id: {row['room']} — use this as OPENBURROW_RELAY_WORKSPACE if overriding manually"
        )

    emit(context, data, human_renderer=render)


@app.command("invite")
def invite(
    ctx: typer.Context,
    room: Annotated[str, typer.Option("--room", "-r", help="Room id (default: joined room).")] = "",
    role: Annotated[str, typer.Option("--role", help="viewer, maintainer or owner")] = "maintainer",
    days: Annotated[int, typer.Option("--days", help="Invite lifetime in days.")] = 7,
    max_uses: Annotated[
        int, typer.Option("--max-uses", help="How many times it can be redeemed.")
    ] = 1,
    label: Annotated[str, typer.Option("--label", help="Optional label for the invite.")] = "",
) -> None:
    """Mint an invite for someone else to join your room."""
    import httpx

    context: CliContext = ctx.obj
    saved = _read_saved(context)
    base = str(saved.get("http_url") or "")
    token = str(saved.get("token") or "")
    room_id = room or str(saved.get("room") or "")
    if not base or not token or not room_id:
        warn("join a room first with `burrow relay join`, or set the room and token")
        raise typer.Exit(code=2)
    try:
        response = httpx.post(
            f"{base}/rooms/{room_id}/invites",
            headers={"authorization": f"Bearer {token}"},
            json={"role": role, "days": days, "max_uses": max_uses, "label": label},
            timeout=15.0,
        )
    except httpx.HTTPError as exc:
        warn(f"could not reach relay: {exc}")
        raise typer.Exit(code=1) from exc
    if response.status_code >= 400:
        warn(f"relay refused invite creation ({response.status_code}): {response.text[:300]}")
        raise typer.Exit(code=1)
    payload = response.json()

    def render(row: dict[str, Any]) -> None:
        success(f"invite for room {room_id}:")
        typer.echo(str(row.get("token") or ""))
        invite_info = row.get("invite") or {}
        info(
            f"role {(invite_info or {}).get('role')} · expires {(invite_info or {}).get('expires_at')} · "
            f"max uses {(invite_info or {}).get('max_uses')}"
        )

    emit(context, payload, human_renderer=render)


@app.command("status")
def status(ctx: typer.Context) -> None:
    """Show the saved room membership and whether the relay answers."""
    import httpx

    context: CliContext = ctx.obj
    saved = _read_saved(context)
    if not saved:
        emit(
            context,
            {"joined": False},
            human_renderer=lambda _: info("not joined to a relay room — run `burrow relay join`"),
        )
        return
    online = False
    detail: dict[str, Any] = {}
    base = str(saved.get("http_url") or "")
    token = str(saved.get("token") or "")
    room_id = str(saved.get("room") or "")
    if base and token and room_id:
        try:
            response = httpx.get(
                f"{base}/rooms/{room_id}",
                headers={"authorization": f"Bearer {token}"},
                timeout=8.0,
            )
            if response.status_code < 400:
                online = True
                detail = response.json()
        except httpx.HTTPError:
            online = False
    data = {
        "joined": True,
        "online": online,
        "saved": {k: v for k, v in saved.items() if k != "token"},
        **detail,
    }

    def render(row: dict[str, Any]) -> None:
        label = "online" if row.get("online") else "relay unreachable or token expired"
        success(f"room {saved.get('room')} as {saved.get('subject')} — {label}")
        if detail:
            info(f"members {detail.get('members')} · connections {detail.get('connections')}")

    emit(context, data, human_renderer=render)
