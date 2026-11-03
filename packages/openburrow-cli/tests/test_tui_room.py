"""The dashboard's room pane and command line."""

from __future__ import annotations

import asyncio
from typing import Any

from textual.widgets import Input, RichLog

from openburrow.cli.tui import BurrowTui, run_line


class _Daemon:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def call(self, method: str, **params: Any) -> Any:
        self.calls.append((method, params))
        if method == "session.show":
            return {
                "session": {"name": "room", "status": "active"},
                "running_lanes": [
                    {"id": "l1", "name": "claude-code", "harness": "claude-code", "status": "idle"},
                ],
            }
        if method == "bus.tail":
            if params["since_seq"]:
                return []
            return [
                {"seq": 1, "event_type": "bus.message.sent", "summary": "titan: [b]hi[/b] @all"},
                {"seq": 2, "event_type": "files.changed", "summary": "index.html"},
            ]
        if method == "chat.task_create":
            return {"id": "t1"}
        if method == "chat.fan":
            return {"agents": [t for t in params["to"] if t == "claude-code"]}
        return {}


def test_plain_text_goes_to_the_room() -> None:
    daemon = _Daemon()
    assert asyncio.run(run_line(daemon, "s", "hello @claude-code")) == ""
    assert daemon.calls == [
        (
            "bus.message",
            {"session": "s", "body": "hello @claude-code", "recipients": [], "lane": ""},
        )
    ]


def test_commands() -> None:
    daemon = _Daemon()
    assert asyncio.run(run_line(daemon, "s", "/fan @claude-code build snake")) == (
        "fanned out to claude-code"
    )
    assert asyncio.run(run_line(daemon, "s", "/kick nobody")) == "no agent called nobody"
    assert asyncio.run(run_line(daemon, "s", "/kick claude-code")) == "claude-code removed"
    assert "/fan" in asyncio.run(run_line(daemon, "s", "/what"))


def test_chat_lands_in_the_room_pane_and_the_rest_in_the_feed() -> None:
    async def scenario() -> None:
        daemon = _Daemon()
        app = BurrowTui(daemon, "s")
        async with app.run_test() as pilot:
            chat = app.query_one("#chat", RichLog)
            feed = app.query_one("#feed", RichLog)
            for _ in range(100):  # wait for the first poll, not a fixed time: CI is slow
                if chat.lines and feed.lines:
                    break
                await pilot.pause(0.1)
            assert any("[b]hi[/b]" in line.text for line in chat.lines)  # not read as markup
            assert any("index.html" in line.text for line in feed.lines)
            assert not any("index.html" in line.text for line in chat.lines)
            assert app.focused is app.query_one("#say", Input)
            await pilot.press(*"yo", "enter")
            for _ in range(50):
                if any(m == "bus.message" for m, _ in daemon.calls):
                    break
                await pilot.pause(0.1)
            assert (
                "bus.message",
                {"session": "s", "body": "yo", "recipients": [], "lane": ""},
            ) in daemon.calls

    asyncio.run(scenario())
