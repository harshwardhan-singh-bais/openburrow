"""The room: who a chat message reaches, and the brakes on agent loops.

Drives the real daemon with mock lanes. ``record_lane_input`` is the hook the
inbound pipeline calls after governance, just before injecting into the
harness, so it is the honest "this agent received it" signal.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from daemon_e2e import prepare_repo, start_harness, wait_until
from openburrow.core.db.engine import close_all
from openburrow.daemon import handlers as handlers_mod

pytestmark = pytest.mark.integration


async def _room(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, names: list[str]) -> Any:
    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    harness = await start_harness(root, monkeypatch=monkeypatch)
    created = await harness.create_session(lanes=[{"name": n, "harness": "mock"} for n in names])
    sid = created["id"]
    assert await wait_until(lambda: len(harness.sessions.running_lanes(sid)) == len(names))
    received: list[str] = []
    original = harness.sessions.record_lane_input

    def spy(lane: Any, text: str) -> Any:
        received.append(lane.name)
        return original(lane, text)

    monkeypatch.setattr(harness.sessions, "record_lane_input", spy)
    return harness, sid, received


async def test_human_message_without_mention_reaches_every_agent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, received = await _room(tmp_path, monkeypatch, ["alice", "bob", "carol"])
    try:
        result = await harness.call("bus.message", session=sid, body="morning all, plan?")
        assert sorted(result["delivered_to"]) == ["alice", "bob", "carol"]
        assert sorted(received) == ["alice", "bob", "carol"]
    finally:
        await harness.stop()
        await close_all()


async def test_mention_reaches_only_the_mentioned(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, received = await _room(tmp_path, monkeypatch, ["alice", "bob", "carol"])
    try:
        result = await harness.call("bus.message", session=sid, body="@bob can you review?")
        assert result["delivered_to"] == ["bob"]
        assert received == ["bob"]
    finally:
        await harness.stop()
        await close_all()


async def test_agent_message_without_mention_wakes_nobody(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, received = await _room(tmp_path, monkeypatch, ["alice", "bob"])
    try:
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        alice_id = lanes["alice"]["id"]
        quiet = await harness.call("bus.message", session=sid, lane=alice_id, body="done with x")
        assert quiet["delivered_to"] == [] and received == []
        loud = await harness.call("bus.message", session=sid, lane=alice_id, body="@bob ready")
        assert loud["delivered_to"] == ["bob"]
        assert "alice" not in received, "an agent never receives its own message"
    finally:
        await harness.stop()
        await close_all()


async def test_agent_loop_is_held_and_a_human_releases_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(handlers_mod, "CHAT_AGENT_DELIVERIES_PER_MIN", 3)
    harness, sid, _received = await _room(tmp_path, monkeypatch, ["alice", "bob"])
    try:
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        a, b = lanes["alice"]["id"], lanes["bob"]["id"]
        results = [
            await harness.call("bus.message", session=sid, lane=sender, body=f"@{to} ping {i}")
            for i, (sender, to) in enumerate([(a, "bob"), (b, "alice")] * 3)
        ]
        held = [r for r in results if r["held"]]
        assert held, "agents ping-ponging must be held"
        assert all(r["delivered_to"] == [] for r in held)
        await harness.call("bus.message", session=sid, body="ok, carry on")
        again = await harness.call("bus.message", session=sid, lane=a, body="@bob resuming")
        assert again["delivered_to"] == ["bob"], "a human message resets the brake"
    finally:
        await harness.stop()
        await close_all()


async def test_fan_out_gives_each_target_its_own_task_and_wakes_only_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, received = await _room(tmp_path, monkeypatch, ["alice", "bob", "carol"])
    try:
        result = await harness.call(
            "chat.fan", session=sid, task="build snake", to=["alice", "carol"]
        )
        assert result["agents"] == ["alice", "carol"]
        assert sorted(result["delivered_to"]) == ["alice", "carol"]
        assert sorted(received) == ["alice", "carol"]
        board = await harness.call("chat.task_list", session=sid)
        assert sorted(t["assignee"] for t in board if t["title"] == "build snake") == [
            "alice",
            "carol",
        ]
        nobody = await harness.call("chat.fan", session=sid, task="x", to=["nobody"])
        assert nobody["agents"] == []
    finally:
        await harness.stop()
        await close_all()
