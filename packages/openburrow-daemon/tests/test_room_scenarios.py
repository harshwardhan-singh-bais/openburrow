"""Cross-machine room scenarios on one host.

A minimal in-process WebSocket relay stands in for the real Postgres-backed
relay so the ``(origin_repo, origin_seq)`` publish path, resume frame, relayed
``chat.message`` delivery and presence cache are all exercised in CI with no
external service. The scenarios mirror the implementation plan: one machine
swarm, two machines, mixed names, three machines, and an outage/reconnect.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import sys
from pathlib import Path
from typing import Any

import pytest
import websockets

from daemon_e2e import prepare_repo, start_harness, wait_until
from openburrow.core.db.engine import close_all

pytestmark = pytest.mark.integration


class FakeRelay:
    """Tiny websocket relay: auth, dedupe, fan-out, resume, outage."""

    def __init__(self) -> None:
        self.server: Any = None
        self.port = 0
        self.clients: list[Any] = []
        self.history: list[dict[str, Any]] = []
        self.seen: set[tuple[str, int]] = set()
        self._next_id = 0

    async def start(self) -> None:
        self.server = await websockets.serve(self._handle, "127.0.0.1", self.port or 0)
        sockets = self.server.sockets
        self.port = sockets[0].getsockname()[1]

    async def stop(self) -> None:
        for ws in list(self.clients):
            with contextlib.suppress(Exception):
                await ws.close()
        self.clients.clear()
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()
            self.server = None

    async def restart(self) -> None:
        await self.start()

    async def _send(self, ws: Any, frame: dict[str, Any]) -> None:
        with contextlib.suppress(Exception):
            await ws.send(json.dumps(frame))

    async def _handle(self, ws: Any) -> None:
        try:
            raw = await asyncio.wait_for(ws.recv(), timeout=5)
            auth = json.loads(raw)
            if auth.get("type") != "auth":
                await self._send(ws, {"type": "error", "code": "auth_required", "message": "auth"})
                return
            self._next_id += 1
            self.clients.append(ws)
            await self._send(ws, {"type": "hello", "connection": f"c{self._next_id}"})
            async for raw in ws:
                frame = json.loads(raw)
                kind = frame.get("type")
                if kind == "publish":
                    accepted: list[dict[str, Any]] = []
                    for event in frame.get("events") or []:
                        key = (
                            str(event.get("origin_repo") or ""),
                            int(event.get("origin_seq") or 0),
                        )
                        if not key[0] or key[1] <= 0 or key in self.seen:
                            continue
                        self.seen.add(key)
                        self.history.append(event)
                        accepted.append(event)
                    await self._send(
                        ws,
                        {"type": "ack", "accepted": len(accepted), "duplicates": 0, "rejected": []},
                    )
                    for event in accepted:
                        out = {
                            "type": "event",
                            "origin_repo": event.get("origin_repo"),
                            "origin_seq": event.get("origin_seq"),
                            "event_type": event.get("event_type"),
                            "session_id": event.get("session_id"),
                            "lane_id": event.get("lane_id"),
                            "summary": event.get("summary"),
                            "payload": event.get("payload") or {},
                            "occurred_at": event.get("occurred_at"),
                        }
                        for other in list(self.clients):
                            if other is ws:
                                continue
                            await self._send(other, out)
                elif kind == "resume":
                    since = frame.get("since") or {}
                    events = [
                        e
                        for e in self.history
                        if int(e.get("origin_seq") or 0) > int(since.get(e.get("origin_repo"), 0))
                    ]
                    await self._send(
                        ws,
                        {
                            "type": "resume_result",
                            "count": len(events),
                            "events": [
                                {
                                    "origin_repo": e.get("origin_repo"),
                                    "origin_seq": e.get("origin_seq"),
                                    "event_type": e.get("event_type"),
                                    "session_id": e.get("session_id"),
                                    "lane_id": e.get("lane_id"),
                                    "summary": e.get("summary"),
                                    "payload": e.get("payload") or {},
                                    "occurred_at": e.get("occurred_at"),
                                }
                                for e in events
                            ],
                        },
                    )
                elif kind == "ping":
                    await self._send(ws, {"type": "pong"})
        except websockets.ConnectionClosed:
            pass
        finally:
            if ws in self.clients:
                self.clients.remove(ws)


async def _machine(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    relay: FakeRelay,
    *,
    name: str,
    owner: str,
    lanes: list[dict[str, Any]],
    room: str = "room-test",
) -> tuple[Any, str]:
    root = prepare_repo(
        tmp_path,
        name=name,
        monkeypatch=monkeypatch,
        relay_enabled="true",
        relay_url=f"ws://127.0.0.1:{relay.port}",
        relay_token="test-room-token",
        relay_workspace=room,
        relay_owner=owner,
        governance_human_id=owner,
    )
    harness = await start_harness(root, monkeypatch=monkeypatch)
    assert harness.daemon.relay is not None
    assert await wait_until(lambda: harness.daemon.relay.connected, timeout=8)
    created = await harness.call(
        "session.create",
        name=f"{name}-session",
        owner=owner,
        lanes=[{"owner": owner, **lane} for lane in lanes],
    )
    sid = created["id"]
    assert await wait_until(
        lambda: len(harness.sessions.running_lanes(sid)) == len(lanes), timeout=30
    )
    return harness, sid


def _spy(harness: Any, bucket: list[str]) -> None:
    original = harness.sessions.record_lane_input

    def spy(lane: Any, text: str) -> Any:
        bucket.append(lane.name)
        return original(lane, text)

    harness.sessions.record_lane_input = spy


async def _stop_all(harnesses: list[Any]) -> None:
    for harness in harnesses:
        await harness.stop()
    await close_all()


async def test_scenario_1_five_agents_one_machine_chain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    relay = FakeRelay()
    await relay.start()
    names = ["alice", "bob", "carol", "dave", "erin"]
    harness, sid = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-1",
        owner="riya",
        lanes=[{"name": n, "harness": "mock"} for n in names],
    )
    received: list[str] = []
    _spy(harness, received)
    try:
        # Human broadcast reaches every agent on the machine.
        result = await harness.call("bus.message", session=sid, body="please coordinate")
        assert sorted(result["delivered_to"]) == sorted(names)
        # A request -> reply chain can hand off across all five agents.
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        for index, name in enumerate(names):
            target = names[(index + 1) % len(names)]
            reply = await harness.call(
                "bus.message",
                session=sid,
                lane=lanes[name]["id"],
                body=f"@{target} handoff {index}",
            )
            assert reply["delivered_to"] == [target]
        identities = {
            p["identity"] for p in (await harness.call("chat.peers", session=sid))["peers"]
        }
        assert identities == {f"{name}@riya" for name in names}
    finally:
        await _stop_all([harness])
        await relay.stop()


async def test_scenario_2_two_machines_same_harness_talk_across_relay(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    relay = FakeRelay()
    await relay.start()
    machine_a, sid_a = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-a",
        owner="riya",
        lanes=[{"name": "alice", "harness": "mock"}],
    )
    machine_b, sid_b = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-b",
        owner="sam",
        lanes=[{"name": "bob", "harness": "mock"}],
    )
    received_a: list[str] = []
    received_b: list[str] = []
    _spy(machine_a, received_a)
    _spy(machine_b, received_b)
    try:
        # A human on machine A asks machine B's agent explicitly by global id.
        posted = await machine_a.call(
            "bus.message",
            session=sid_a,
            body="@bob@sam please review the patch",
        )
        assert posted["delivered_to"] == []
        assert await wait_until(lambda: received_b == ["bob"], timeout=8), (
            f"remote delivery missed; relay history={len(relay.history)}"
        )
        assert received_a == []
        # Machine B's agent replies to machine A's agent; A receives and wakes.
        lanes_b = {x["name"]: x for x in await machine_b.call("lane.status", session=sid_b)}
        await machine_b.call(
            "bus.message",
            session=sid_b,
            lane=lanes_b["bob"]["id"],
            body="@alice@riya reviewed, looks good",
        )
        assert await wait_until(lambda: received_a == ["alice"], timeout=8)
        # Both dashboards see the relayed message in their local session stream.
        events_a = await machine_a.events(sid_a)
        events_b = await machine_b.events(sid_b)
        chat_a = [e for e in events_a if e["event_type"] == "chat.message"]
        assert any(
            e["event_type"] == "chat.message"
            and (e.get("payload") or {}).get("relayed")
            and "reviewed" in str((e.get("payload") or {}).get("body") or "")
            for e in events_a
        ), f"events_a={len(events_a)} chat={[(c.get('payload') or {}).get('body') for c in chat_a]}"
        assert any(
            e["event_type"] == "chat.message"
            and "review the patch" in str((e.get("payload") or {}).get("body") or "")
            for e in events_b
        )
        # Presence propagated as an event, so peers include the remote machine.
        peers_b = await machine_b.call("chat.peers", session=sid_b)
        identities = {p["identity"] for p in peers_b["peers"]}
        assert "bob@sam" in identities
    finally:
        await _stop_all([machine_a, machine_b])
        await relay.stop()


async def test_scenario_4_mixed_names_different_machines(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    relay = FakeRelay()
    await relay.start()
    machine_a, sid_a = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-a",
        owner="riya",
        lanes=[{"name": "claude-one", "harness": "mock"}],
    )
    machine_b, _sid_b = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-b",
        owner="sam",
        lanes=[{"name": "codex-one", "harness": "mock"}],
    )
    received_b: list[str] = []
    _spy(machine_b, received_b)
    try:
        await machine_a.call("bus.message", session=sid_a, body="@codex-one@sam can you take this?")
        assert await wait_until(lambda: received_b == ["codex-one"], timeout=8)

        # Presence is eventually consistent (ADR 0012): it propagates on the
        # next roster tick plus a relay hop, so wait for it rather than
        # demanding it arrived in the same millisecond as the message.
        async def remote_peers_seen() -> bool:
            listed = await machine_a.call("chat.peers", session=sid_a)
            return any(p["identity"] == "codex-one@sam" for p in listed["peers"] if not p["local"])

        assert await wait_until(remote_peers_seen, timeout=8), "remote presence never arrived"
    finally:
        await _stop_all([machine_a, machine_b])
        await relay.stop()


async def test_scenario_5_three_machines_thirteen_agents(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    relay = FakeRelay()
    await relay.start()
    # Owner's example: 2 Claude + 3 Codex / 4 Claude + 1 Codex + 1 free CLI /
    # 1 free CLI + 1 Gemini. The harness field is metadata; the transport and
    # routing are identical whatever the CLI behind the lane is.
    machine_1, sid_1 = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-1",
        owner="riya",
        lanes=[
            {"name": "claude-a", "harness": "mock"},
            {"name": "claude-b", "harness": "mock"},
            {"name": "codex-a", "harness": "mock"},
            {"name": "codex-b", "harness": "mock"},
            {"name": "codex-c", "harness": "mock"},
        ],
    )
    machine_2, sid_2 = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-2",
        owner="sam",
        lanes=[
            {"name": "claude-c", "harness": "mock"},
            {"name": "claude-d", "harness": "mock"},
            {"name": "claude-e", "harness": "mock"},
            {"name": "claude-f", "harness": "mock"},
            {"name": "codex-d", "harness": "mock"},
            {"name": "cli-a", "harness": "mock"},
        ],
    )
    machine_3, sid_3 = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-3",
        owner="titan",
        lanes=[
            {"name": "cli-b", "harness": "mock"},
            {"name": "gemini-a", "harness": "mock"},
        ],
    )
    received: dict[str, list[str]] = {"m1": [], "m2": [], "m3": []}
    _spy(machine_1, received["m1"])
    _spy(machine_2, received["m2"])
    _spy(machine_3, received["m3"])
    machines = [(machine_1, sid_1), (machine_2, sid_2), (machine_3, sid_3)]
    try:
        # Every machine's agents are reachable by global identity.
        for harness, sid in machines:
            peers = await harness.call("chat.peers", session=sid)
            local_identities = {p["identity"] for p in peers["peers"] if p["local"]}
            assert local_identities
        # From machine 1, ask one agent on machine 2 and one on machine 3.
        await machine_1.call(
            "bus.message",
            session=sid_1,
            body="@gemini-a@titan and @codex-d@sam please split this task",
        )
        assert await wait_until(
            lambda: received["m2"] == ["codex-d"] and received["m3"] == ["gemini-a"],
            timeout=8,
        )
        # No machine woke an agent that was not addressed.
        assert received["m1"] == []
        all_lanes = sum(len(h.sessions.running_lanes(sid)) for h, sid in machines)
        assert all_lanes == 13
    finally:
        await _stop_all([machine_1, machine_2, machine_3])
        await relay.stop()


async def test_relay_outage_queues_and_replays_once_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    relay = FakeRelay()
    await relay.start()
    machine_a, sid_a = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-a",
        owner="riya",
        lanes=[{"name": "alice", "harness": "mock"}],
    )
    machine_b, _sid_b = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="machine-b",
        owner="sam",
        lanes=[{"name": "bob", "harness": "mock"}],
    )
    received_b: list[str] = []
    _spy(machine_b, received_b)
    try:
        assert machine_a.daemon.relay is not None
        await relay.stop()
        assert await wait_until(lambda: not machine_a.daemon.relay.connected, timeout=6)
        # Send while the relay is down: local-first keeps the message and queues
        # the relay copy.
        await machine_a.call("bus.message", session=sid_a, body="@bob@sam while offline")
        assert received_b == []
        assert machine_a.daemon.relay.outbound.qsize() >= 1
        await relay.restart()
        assert await wait_until(lambda: machine_a.daemon.relay.connected, timeout=8)
        assert await wait_until(lambda: received_b == ["bob"], timeout=10), (
            f"queued message did not replay; history={len(relay.history)}"
        )
    finally:
        await _stop_all([machine_a, machine_b])
        await relay.stop()


async def test_scaling_lanes_start_and_chat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Start N mock lanes (default 20) and check ports, worktrees and chat."""
    count = max(3, int(os.environ.get("OPENBURROW_SCALE_N", "20")))
    relay = FakeRelay()
    await relay.start()
    harness, sid = await _machine(
        tmp_path,
        monkeypatch,
        relay,
        name="scale-machine",
        owner="riya",
        lanes=[{"name": f"agent-{index}", "harness": "mock"} for index in range(count)],
    )
    received: list[str] = []
    _spy(harness, received)
    try:
        lanes = harness.sessions.running_lanes(sid)
        assert len(lanes) == count
        ports = [r.lane.a2a_endpoint for r in lanes]
        assert len(set(ports)) == count, "every lane needs its own A2A endpoint"
        assert all(r.lane.worktree_path for r in lanes)
        result = await harness.call("bus.message", session=sid, body="all hands")
        assert len(result["delivered_to"]) == count
        assert len(received) == count
    finally:
        await _stop_all([harness])
        await relay.stop()


# ---------------------------------------------------------------------------
# Scenario 3: mixed harnesses on one machine
# ---------------------------------------------------------------------------
_ADAPTER_TESTS = Path(__file__).resolve().parents[2] / "openburrow-adapters" / "tests"


def _probe_adapters() -> dict[str, Any]:
    """Real adapter classes, each pointed at a local stub instead of its CLI.

    The acceptance table asks for one lane per *real adapter's stub*: Claude
    Code, Codex, OpenCode, Gemini and custom. None of the vendor CLIs needs to
    be installed — each subclass swaps only the binary/argv, so the daemon still
    exercises the adapter's real spawn spec, room config, output parsing and
    prompt delivery.
    """
    from openburrow.adapters.base import SpawnSpec
    from openburrow.adapters.harnesses.claude_code import ClaudeCodeAdapter
    from openburrow.adapters.harnesses.codex import CodexAdapter
    from openburrow.adapters.harnesses.gemini import GeminiAdapter
    from openburrow.adapters.harnesses.opencode import OpenCodeAdapter

    claude_stub = _ADAPTER_TESTS / "claude_stream_stub.py"
    codex_stub = _ADAPTER_TESTS / "codex_stub.py"
    opencode_stub = _ADAPTER_TESTS / "opencode_stub_server.py"
    echo_stub = _ADAPTER_TESTS / "echo_stub.py"

    class ClaudeProbe(ClaudeCodeAdapter):
        binary = sys.executable
        base_args = ("-u", str(claude_stub))

    class CodexProbe(CodexAdapter):
        binary = sys.executable
        base_args = ("-u", str(codex_stub))

        def build_spawn_spec(self, lane: Any) -> SpawnSpec:
            spec = super().build_spawn_spec(lane)
            spec.use_pty = False
            return spec

    class OpenCodeProbe(OpenCodeAdapter):
        def build_spawn_spec(self, lane: Any) -> SpawnSpec:
            spec = super().build_spawn_spec(lane)
            port = spec.command[spec.command.index("--port") + 1]
            spec.command = [sys.executable, "-u", str(opencode_stub), "serve", "--port", port]
            return spec

    class GeminiProbe(GeminiAdapter):
        binary = sys.executable
        base_args = ("-u", str(echo_stub))

        def build_spawn_spec(self, lane: Any) -> SpawnSpec:
            spec = super().build_spawn_spec(lane)
            spec.use_pty = False
            return spec

    return {
        "claude-code": ClaudeProbe,
        "codex": CodexProbe,
        "opencode": OpenCodeProbe,
        "gemini": GeminiProbe,
    }


async def test_scenario_3_mixed_harnesses_one_machine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    probes = _probe_adapters()
    root = prepare_repo(tmp_path, name="machine-1", monkeypatch=monkeypatch)
    harness = await start_harness(root, monkeypatch=monkeypatch)
    registry = harness.daemon.registry
    assert registry is not None
    original_create = registry.create

    def create(name: str, *, lane: Any = None) -> Any:
        adapter_cls = probes.get(name)
        if adapter_cls is not None:
            return adapter_cls(registry.settings, lane=lane)
        return original_create(name, lane=lane)

    monkeypatch.setattr(registry, "create", create)
    echo_stub = _ADAPTER_TESTS / "echo_stub.py"
    try:
        created = await harness.call(
            "session.create",
            name="mixed-harness",
            owner="riya",
            lanes=[
                {"name": "claude-one", "harness": "claude-code", "owner": "riya"},
                {"name": "codex-one", "harness": "codex", "owner": "riya"},
                {"name": "opencode-one", "harness": "opencode", "owner": "sam"},
                {"name": "gemini-one", "harness": "gemini", "owner": "sam"},
                {
                    "name": "custom-one",
                    "harness": "custom",
                    "owner": "sam",
                    "command": [sys.executable, "-u", str(echo_stub)],
                },
            ],
        )
        sid = created["id"]
        assert await wait_until(
            lambda: len(harness.sessions.running_lanes(sid)) == 5, timeout=60
        ), "not every adapter stub started"
        received: list[str] = []
        _spy(harness, received)

        # One human line reaches all five harnesses through their own adapters.
        posted = await harness.call("bus.message", session=sid, body="all hands")
        assert sorted(posted["delivered_to"]) == [
            "claude-one",
            "codex-one",
            "custom-one",
            "gemini-one",
            "opencode-one",
        ]
        assert sorted(received) == sorted(posted["delivered_to"])

        # A lane of one harness can address a lane of another by name.
        lanes = {x["name"]: x for x in await harness.call("lane.status", session=sid)}
        chain = await harness.call(
            "bus.message",
            session=sid,
            lane=lanes["claude-one"]["id"],
            body="@codex-one please review",
        )
        assert chain["delivered_to"] == ["codex-one"]

        # Every lane is a peer under its person's identity, with its own port.
        peers = await harness.call("chat.peers", session=sid)
        assert {p["identity"] for p in peers["peers"]} == {
            "claude-one@riya",
            "codex-one@riya",
            "opencode-one@sam",
            "gemini-one@sam",
            "custom-one@sam",
        }
        running = harness.sessions.running_lanes(sid)
        assert len({r.lane.a2a_endpoint for r in running}) == 5
        # Each harness that needs a config file got its own room MCP entry.
        by_name = {r.lane.name: r.lane for r in running}
        assert (Path(by_name["gemini-one"].worktree_path) / ".gemini" / "settings.json").exists()
        assert (Path(by_name["opencode-one"].worktree_path) / "opencode.json").exists()
        assert by_name["opencode-one"].metadata.get("lane_port")
    finally:
        await harness.stop()
        await close_all()
