"""``burrow login`` / ``logout`` / ``whoami``: your OpenBurrow account on this machine.

Login is a browser round trip over a loopback port, the same shape as
``gh auth login --web`` and ``vercel login``: the CLI listens on
``127.0.0.1:<random>``, opens ``<web>/cli-login``, you sign in there with
Google or GitHub (Clerk), and the page sends the browser back to the CLI with a
relay-issued CLI token and a ``state`` value the CLI checks.

Rejected: a device-code flow. It needs a polling endpoint and a short-code
table on the relay for no gain on a machine that has a browser, and a headless
box can still copy the token by hand (``burrow login --token``).

The token goes to the OS keyring. Without one it lands in
``~/.openburrow/account.json`` with owner-only permissions, and the CLI says
so: a credential written to a plaintext path without telling anyone is the
kind of surprise that gets a tool banned from a laptop.
"""

from __future__ import annotations

import contextlib
import json
import os
import secrets
import stat
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import parse_qs, urlencode, urlparse

import typer

from openburrow.cli.context import CliContext
from openburrow.cli.output import emit, info, success, warn
from openburrow.core.paths import global_home

#: Where the hosted website lives. Override with OPENBURROW_WEB_URL or --web.
DEFAULT_WEB_URL = "https://openburrow.dev"
_KEYRING_SERVICE = "openburrow"
_KEYRING_KEY = "account_token"
_LOGIN_TIMEOUT_S = 300


def web_url(override: str = "") -> str:
    return (override or os.environ.get("OPENBURROW_WEB_URL", "") or DEFAULT_WEB_URL).rstrip("/")


def _account_file() -> Path:
    return global_home() / "account.json"


def load_account() -> dict[str, Any]:
    """The saved account (relay URL, user, token), or ``{}`` when signed out."""
    try:
        data: dict[str, Any] = json.loads(_account_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not data.get("token"):
        with contextlib.suppress(Exception):
            import keyring

            data["token"] = keyring.get_password(_KEYRING_SERVICE, _KEYRING_KEY) or ""
    return data if data.get("token") and data.get("relay") else {}


def _save_account(data: dict[str, Any]) -> str:
    """Persist the account; returns where the token went, because that matters."""
    record = dict(data)
    where = "the OS keyring"
    try:
        import keyring

        keyring.set_password(_KEYRING_SERVICE, _KEYRING_KEY, str(record.pop("token")))
    except Exception:
        record["token"] = data["token"]
        where = f"{_account_file()} (plaintext, owner-only)"
    path = _account_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    with contextlib.suppress(OSError):
        path.chmod(stat.S_IRUSR | stat.S_IWUSR)
    return where


def _forget_account() -> None:
    with contextlib.suppress(Exception):
        import keyring

        keyring.delete_password(_KEYRING_SERVICE, _KEYRING_KEY)
    with contextlib.suppress(OSError):
        _account_file().unlink()


def account_request(method: str, path: str, *, json_body: Any = None) -> dict[str, Any]:
    """Call the relay's ``/me`` API as the signed-in user; exits with a hint on failure."""
    import httpx

    account = load_account()
    if not account:
        warn("not signed in — run `burrow login`")
        raise typer.Exit(code=2)
    try:
        response = httpx.request(
            method,
            f"{account['relay']}/me{path}",
            headers={"authorization": f"Bearer {account['token']}"},
            json=json_body,
            timeout=15.0,
        )
    except httpx.HTTPError as exc:
        warn(f"could not reach relay at {account['relay']}: {exc}")
        raise typer.Exit(code=1) from exc
    if response.status_code == 401:
        warn("your login expired or was signed out — run `burrow login`")
        raise typer.Exit(code=2)
    if response.status_code >= 400:
        warn(f"relay refused ({response.status_code}): {response.text[:300]}")
        raise typer.Exit(code=1)
    result: dict[str, Any] = response.json()
    return result


def _wait_for_callback(web: str, expected_state: str) -> dict[str, str]:
    """Serve one loopback request and return its query parameters."""
    received: dict[str, str] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
            ok = secrets.compare_digest(query.get("state", ""), expected_state)
            if ok and query.get("token") and query.get("relay"):
                received.update(query)
            body = (
                "Signed in. You can close this tab and go back to your terminal."
                if received
                else "That sign-in did not match this terminal. Run `burrow login` again."
            )
            self.send_response(200 if received else 400)
            self.send_header("content-type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write(body.encode("utf-8"))

        def log_message(self, *_args: Any) -> None:  # keep the terminal clean
            return

    server = HTTPServer(("127.0.0.1", 0), Handler)
    server.timeout = 1.0
    deadline = threading.Event()
    timer = threading.Timer(_LOGIN_TIMEOUT_S, deadline.set)
    timer.start()
    try:
        _open_login_page(web, server.server_address[1], expected_state)
        while not received and not deadline.is_set():
            server.handle_request()
    finally:
        timer.cancel()
        server.server_close()
    return received


def _open_login_page(web: str, port: int, state: str) -> None:
    url = f"{web}/cli-login?{urlencode({'port': port, 'state': state})}"
    info("opening your browser to sign in…")
    info(f"if it does not open, visit: {url}")
    with contextlib.suppress(Exception):
        webbrowser.open(url)


def login(
    ctx: typer.Context,
    web: Annotated[str, typer.Option("--web", help="Website URL (default: openburrow.dev).")] = "",
    token: Annotated[
        str, typer.Option("--token", help="Paste a CLI token instead of opening a browser.")
    ] = "",
    relay: Annotated[str, typer.Option("--relay", help="Relay URL, with --token.")] = "",
) -> None:
    """Sign in to your OpenBurrow account (Google or GitHub) from this machine."""
    if ctx.invoked_subcommand is not None:
        return
    context: CliContext = ctx.obj
    if token:
        if not relay:
            warn("--token needs --relay (shown next to the token on the website)")
            raise typer.Exit(code=2)
        received = {"token": token, "relay": relay}
    else:
        received = _wait_for_callback(web_url(web), secrets.token_urlsafe(24))
        if not received:
            warn("sign-in timed out — run `burrow login` again")
            raise typer.Exit(code=1)

    account = {
        "relay": received["relay"].rstrip("/"),
        "web": web_url(web),
        "token": received["token"],
    }
    where = _save_account(account)
    me = account_request("GET", "")
    user = me.get("user") or {}
    _save_account({**account, "user": user})

    def render(_: dict[str, Any]) -> None:
        success(f"signed in as {user.get('name') or user.get('email')} ({user.get('email')})")
        info(f"token saved to {where}")
        rooms = me.get("rooms") or []
        if rooms:
            info(
                f"your rooms: {', '.join(r['name'] for r in rooms)} — `burrow relay join --room <id>`"
            )

    emit(
        context, {"user": user, "relay": account["relay"], "saved_to": where}, human_renderer=render
    )


def logout(ctx: typer.Context) -> None:
    """Sign out on every machine and forget the token here."""
    context: CliContext = ctx.obj
    if load_account():
        with contextlib.suppress(typer.Exit):
            account_request("POST", "/logout")
    _forget_account()
    emit(context, {"signed_out": True}, human_renderer=lambda _: success("signed out"))


def whoami(ctx: typer.Context) -> None:
    """Show the signed-in account and its rooms."""
    context: CliContext = ctx.obj
    me = account_request("GET", "")

    def render(data: dict[str, Any]) -> None:
        user = data.get("user") or {}
        success(f"{user.get('name')} <{user.get('email')}>")
        for room in data.get("rooms") or []:
            info(f"  {room['id']}  {room['name']}  ({room.get('role')})")

    emit(context, me, human_renderer=render)


__all__ = ["account_request", "load_account", "login", "logout", "web_url", "whoami"]
