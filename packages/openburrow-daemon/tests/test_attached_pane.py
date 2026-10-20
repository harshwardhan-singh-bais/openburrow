"""A lane in the user's own terminal pane (``burrow open``) is a full room member.

The pane runs the agent's TUI itself; the daemon gates its argv, routes room
messages, and queues them for the pane to type in. This drives the real
daemon: an agent mentions the pane lane, and the pane's inbox poll gets it.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from daemon_e2e import prepare_repo, start_harness, wait_until
from openburrow.cli.commands.pane import as_typed_line
from openburrow.core.db.engine import close_all

pytestmark = pytest.mark.integration


async def test_pane_lane_receives_mentions_and_leaves_cleanly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    harness = await start_harness(root, monkeypatch=monkeypatch)
    try:
        created = await harness.create_session(lanes=[{"name": "bob", "harness": "mock"}])
        sid = created["id"]
        assert await wait_until(lambda: len(harness.sessions.running_lanes(sid)) == 1)

        attached = await harness.call(
            "lane.attach", session=sid, harness="claude-code", name="riya", owner="riya"
        )
        lane_id = attached["lane"]["id"]
        command = attached["command"]
        assert "--mcp-config" in command, "the pane's agent must get the room tools"
        assert "--print" not in command and "-p" not in command, "a pane runs the real TUI"
        assert attached["env"]["OPENBURROW_LANE_ID"] == lane_id

        bob = next(x for x in await harness.call("lane.status", session=sid) if x["name"] == "bob")
        sent = await harness.call(
            "bus.message", session=sid, lane=bob["id"], body="@riya can you review\nauth.py?"
        )
        assert sent["delivered_to"] == ["riya"]

        inbox = await harness.call("lane.inbox", lane=lane_id)
        assert not inbox["closed"] and len(inbox["messages"]) == 1
        line = as_typed_line(inbox["messages"][0])
        assert "\n" not in line and "can you review auth.py?" in line
        assert (await harness.call("lane.inbox", lane=lane_id))["messages"] == []

        room = await harness.call("chat.peers", session=sid)
        peers = {p["name"]: p for p in room["peers"]}
        assert peers["riya"]["presence"] == "online"

        await harness.call("lane.stop", session=sid, lane=lane_id)
        assert (await harness.call("lane.inbox", lane=lane_id))["closed"]
    finally:
        await harness.stop()
        await close_all()
