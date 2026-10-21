"""Room tools beyond plain chat: peers, quiet, tasks, usage, ask-human.

These run against the real daemon and mock lanes; the mock adapter's
``record_lane_input`` hook is used as the honest "this agent received it"
signal, the same hook ``test_room_chat.py`` uses.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from daemon_e2e import prepare_repo, start_harness, wait_until
from openburrow.core.db.engine import close_all
from openburrow.daemon import handlers as handlers_mod

pytestmark = pytest.mark.integration


async def _room(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    lanes: list[dict[str, Any]],
) -> tuple[Any, str, list[str]]:
    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    harness = await start_harness(root, monkeypatch=monkeypatch)
    created = await harness.create_session(lanes=lanes)
    sid = created["id"]
    assert await wait_until(lambda: len(harness.sessions.running_lanes(sid)) == len(lanes))
    received: list[str] = []
    original = harness.sessions.record_lane_input

    def spy(lane: Any, text: str) -> Any:
        received.append(lane.name)
        return original(lane, text)

    monkeypatch.setattr(harness.sessions, "record_lane_input", spy)
    return harness, sid, received


async def test_peers_carry_identity_and_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lanes = [
        {"name": "alice", "harness": "mock", "owner": "riya"},
        {"name": "bob", "harness": "mock", "owner": "sam"},
    ]
    harness, sid, _ = await _room(tmp_path, monkeypatch, lanes)
    try:
        payload = await harness.call("chat.peers", session=sid)
        identities = {p["identity"]: p for p in payload["peers"]}
        assert "alice@riya" in identities
        assert "bob@sam" in identities
        assert identities["alice@riya"]["owner"] == "riya"
        assert identities["bob@sam"]["local"] is True
    finally:
        await harness.stop()
        await close_all()


async def test_shared_task_list_anyone_can_edit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, _ = await _room(
        tmp_path, monkeypatch, [{"name": "alice", "harness": "mock", "owner": "riya"}]
    )
    try:
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        created = await harness.call(
            "chat.task_create",
            session=sid,
            lane=lanes["alice"]["id"],
            title="Review pricing patch",
            description="Check retry paths",
        )
        task_id = created["id"]
        assert created["created_by"] == "alice@riya"
        claimed = await harness.call(
            "chat.task_update",
            session=sid,
            task=task_id,
            action="claim",
            lane=lanes["alice"]["id"],
        )
        assert claimed["status"] == "claimed"
        assert claimed["assignee"] == "alice@riya"
        done = await harness.call(
            "chat.task_update", session=sid, task=task_id, action="complete", by="human"
        )
        assert done["status"] == "done"
        tasks = await harness.call("chat.task_list", session=sid)
        assert tasks[0]["title"] == "Review pricing patch"
        assert tasks[0]["status"] == "done"
        removed = await harness.call(
            "chat.task_update", session=sid, task=task_id, action="remove", by="human"
        )
        assert removed["removed"] is True
        assert await harness.call("chat.task_list", session=sid) == []
    finally:
        await harness.stop()
        await close_all()


async def test_quiet_lane_skips_broadcasts_but_answers_a_direct_human_mention(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, received = await _room(
        tmp_path,
        monkeypatch,
        [{"name": "alice", "harness": "mock"}, {"name": "bob", "harness": "mock"}],
    )
    try:
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        await harness.call("chat.quiet", session=sid, lane=lanes["bob"]["id"], quiet=True)
        broadcast = await harness.call("bus.message", session=sid, body="morning all")
        assert broadcast["delivered_to"] == ["alice"]
        received.clear()
        direct = await harness.call("bus.message", session=sid, body="@bob quick question")
        assert direct["delivered_to"] == ["bob"]
        assert received == ["bob"]
        await harness.call("chat.quiet", session=sid, lane=lanes["bob"]["id"], quiet=False)
        again = await harness.call("bus.message", session=sid, body="welcome back all")
        assert sorted(again["delivered_to"]) == ["alice", "bob"]
    finally:
        await harness.stop()
        await close_all()


async def test_stop_holds_conversation_until_resume_or_human(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, _ = await _room(
        tmp_path,
        monkeypatch,
        [{"name": "alice", "harness": "mock"}, {"name": "bob", "harness": "mock"}],
    )
    try:
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        a = lanes["alice"]["id"]
        await harness.call("chat.stop", session=sid)
        held = await harness.call("bus.message", session=sid, lane=a, body="@bob held")
        assert held["held"]
        assert held["delivered_to"] == []
        await harness.call("chat.resume", session=sid)
        ok = await harness.call("bus.message", session=sid, lane=a, body="@bob free")
        assert ok["delivered_to"] == ["bob"]
    finally:
        await harness.stop()
        await close_all()


async def test_agent_turn_cap_stops_runaway_replies(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(handlers_mod, "CHAT_AGENT_TURNS_PER_HUMAN_TASK", 2)
    harness, sid, _ = await _room(
        tmp_path,
        monkeypatch,
        [{"name": "alice", "harness": "mock"}, {"name": "bob", "harness": "mock"}],
    )
    try:
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        a, b = lanes["alice"]["id"], lanes["bob"]["id"]
        results = []
        for index in range(6):
            sender, target = (a, "bob") if index % 2 == 0 else (b, "alice")
            results.append(
                await harness.call(
                    "bus.message", session=sid, lane=sender, body=f"@{target} ping {index}"
                )
            )
        assert any(result["held"] for result in results), (
            "the turn cap must stop a runaway exchange"
        )
        events = await harness.events(sid)
        assert any(e["event_type"] == "chat.loop_stopped" for e in events)
        human = await harness.call("bus.message", session=sid, body="continue")
        assert human["delivered_to"]
    finally:
        await harness.stop()
        await close_all()


async def test_ask_human_creates_blocking_task_and_answer_resumes_lane(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, received = await _room(
        tmp_path, monkeypatch, [{"name": "alice", "harness": "mock", "owner": "riya"}]
    )
    try:
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        asked = await harness.call(
            "chat.ask_human",
            session=sid,
            lane=lanes["alice"]["id"],
            question="Should I commit?",
        )
        assert asked["owner"] == "riya"
        tasks = await harness.call("task.list", session=sid)
        assert any(t["id"] == asked["task_id"] and t["state"] == "input_required" for t in tasks)
        received.clear()
        answered = await harness.call(
            "chat.respond_human",
            session=sid,
            task=asked["task_id"],
            answer="yes, commit",
            by="riya",
        )
        assert answered["answered"] is True
        assert received == ["alice"]
        tasks = await harness.call("task.list", session=sid)
        assert any(t["id"] == asked["task_id"] and t["state"] == "working" for t in tasks)
    finally:
        await harness.stop()
        await close_all()


async def test_usage_rolls_up_per_agent_and_per_person(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lanes = [
        {"name": "alice", "harness": "mock", "owner": "riya"},
        {"name": "bob", "harness": "mock", "owner": "sam"},
    ]
    harness, sid, _ = await _room(tmp_path, monkeypatch, lanes)
    try:
        for running in harness.sessions.running_lanes(sid):
            running.lane.record_usage(tokens_in=10, tokens_out=5, cost_usd=0.01)
        usage = await harness.call("chat.usage", session=sid)
        assert usage["totals"]["tokens_in"] == 20
        assert {row["identity"] for row in usage["by_agent"]} == {"alice@riya", "bob@sam"}
        assert {row["person"] for row in usage["by_person"]} == {"riya", "sam"}
        assert round(usage["totals"]["cost_usd"], 4) == 0.02
    finally:
        await harness.stop()
        await close_all()


async def test_remote_chat_delivers_to_addressed_lane_and_context_casts_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, sid, received = await _room(
        tmp_path,
        monkeypatch,
        [
            {"name": "alice", "harness": "mock", "owner": "riya"},
            {"name": "bob", "harness": "mock", "owner": "sam"},
        ],
    )
    try:
        # bob@sam is on this machine; alice@riya is not addressed.
        payload = {
            "id": "msg_remote_1",
            "room": "room-test",
            "sender": {
                "identity": "carol@titan",
                "name": "carol",
                "harness": "claude-code",
                "owner": "titan",
                "human": False,
            },
            "recipients": [],
            "mentions": ["bob@sam"],
            "body": "Hi @bob@sam, can you review the branch?",
            "intent": "inform",
            "origin_repo": "remote-machine",
            "origin_seq": 7,
        }
        event = {
            "event_type": "chat.message",
            "summary": "carol: Hi @bob@sam, can you review the branch?",
            "payload": payload,
        }
        await harness.daemon._relay_reemit(event)
        assert await wait_until(lambda: received == ["bob"])
        events = await harness.events(sid)
        assert any(
            e["event_type"] == "chat.message" and e["payload"].get("relayed") for e in events
        )

        # A broadcast from the remote sender is context only: it must not wake
        # alice, and it must not wake bob a second time.
        received.clear()
        broadcast = dict(payload)
        broadcast.update(
            {
                "id": "msg_remote_2",
                "mentions": ["all"],
                "recipients": ["@all"],
                "body": "@all status update, nothing needed",
                "origin_seq": 8,
            }
        )
        await harness.daemon._relay_reemit(
            {"event_type": "chat.message", "summary": "carol: @all status", "payload": broadcast}
        )
        await harness.daemon._relay_reemit(
            {"event_type": "chat.message", "summary": "duplicate", "payload": broadcast}
        )
        assert received == []
    finally:
        await harness.stop()
        await close_all()
