"""End-to-end tests for daemon caps, multi-repo, restart and negotiation resume."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from daemon_e2e import (
    MINIMAL_CONFIG,
    prepare_repo,
    start_harness,
    wait_for_event,
    wait_until,
)
from openburrow.core.config.settings import Settings
from openburrow.core.db.engine import close_all
from openburrow.core.errors import ConfigError
from openburrow.core.models import NegotiationExchange, NegotiationOutcome, Performative
from openburrow.core.paths import BurrowPaths, register_repo
from openburrow.daemon.ipc import IpcClient
from openburrow.daemon.resources import ResourceGovernor

pytestmark = pytest.mark.integration


def test_resource_governor_brakes_and_releases() -> None:
    settings = Settings(daemon_max_cpu_pct=50, daemon_max_mem_mb=512)
    reading = {"cpu": 10.0, "mem": 100.0}
    gov = ResourceGovernor(settings, meter=lambda: (reading["cpu"], reading["mem"]))
    assert gov.enabled
    first, changed = gov.evaluate()
    assert first.pressure is False and changed is False and gov.paused is False

    reading.update(cpu=95.0)
    second, changed = gov.evaluate()
    assert second.pressure is True and changed is True and gov.paused is True
    assert gov.pressure_samples >= 1

    reading.update(cpu=10.0, mem=900.0)
    third, changed = gov.evaluate()
    assert third.over_mem is True and third.pressure is True and changed is False

    reading.update(mem=50.0)
    fourth, changed = gov.evaluate()
    assert fourth.pressure is False and changed is True and gov.paused is False
    assert gov.status()["enabled"] is True


async def test_daemon_resource_cap_pauses_lane_admission(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = prepare_repo(
        tmp_path,
        monkeypatch=monkeypatch,
        daemon_max_cpu_pct=50,
        daemon_max_mem_mb=1024,
        daemon_resource_interval_s=0.05,
    )
    harness = await start_harness(root, monkeypatch=monkeypatch)
    try:
        assert harness.daemon.resources is not None
        harness.daemon.resources._meter = lambda: (99.0, 2000.0)
        assert await wait_until(
            lambda: harness.sessions is not None and harness.sessions.admission_paused
        )
        session_data = await harness.create_session(lanes=[])
        session = await harness.sessions.get_session(session_data["id"])
        with pytest.raises(ConfigError):
            await harness.sessions.start_lane(session, name="paused", harness="mock")
        all_events = await harness.call("bus.tail", limit=200)
        assert any(e.get("event_type") == "daemon.resource_pressure" for e in all_events)
        health = await harness.call("daemon.health")
        assert health["resources"]["paused"] is True

        harness.daemon.resources._meter = lambda: (1.0, 10.0)
        assert await wait_until(
            lambda: harness.sessions is not None and not harness.sessions.admission_paused
        )
        lane = await harness.sessions.start_lane(session, name="resumed", harness="mock")
        assert lane.name == "resumed"
    finally:
        await harness.stop()


async def test_multi_repo_daemon_serves_registered_repos(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Each repo gets its own .openburrow database, as in a real install.
    monkeypatch.delenv("OPENBURROW_STATE_DIR", raising=False)
    primary_root = prepare_repo(tmp_path, "primary", monkeypatch=monkeypatch)
    peer_root = prepare_repo(tmp_path, "peer", monkeypatch=monkeypatch)
    global_dir = BurrowPaths.for_repo(primary_root).global_dir
    register_repo(primary_root, global_dir=global_dir)
    register_repo(peer_root, global_dir=global_dir)
    harness = await start_harness(
        primary_root,
        monkeypatch=monkeypatch,
        daemon_multi_repo="true",
    )
    try:
        assert await wait_until(lambda: len(harness.daemon.peer_daemons) == 1, timeout=20.0)
        repos = await harness.call("daemon.repos")
        roots = {item["repo_root"] for item in repos["repos"]}
        assert str(primary_root) in roots and str(peer_root) in roots
        assert len(repos["repos"]) == 2
        peer_entry = next(item for item in repos["repos"] if item["role"] == "peer")
        # The peer's endpoint answers the same control-plane protocol.
        peer_config = harness.daemon.peer_daemons[str(peer_root)].config
        peer_client = IpcClient(peer_config.paths)
        assert await peer_client.ping() is True
        peer_session = await peer_client.call("session.create", name="peer-session", lanes=[])
        assert peer_session["name"] == "peer-session"
        assert peer_entry["endpoint"] == peer_config.paths.ipc_endpoint
    finally:
        await harness.stop()
        await close_all()
    # Stopping the primary daemon stops its peers too and clears the registry.
    assert harness.daemon.peer_daemons == {}


async def test_daemon_restart_resumes_checkpointed_lane(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    first = await start_harness(root, monkeypatch=monkeypatch)
    try:
        created = await first.create_session(
            lanes=[{"name": "alice", "harness": "mock", "role": "implementer"}]
        )
        session_id = created["id"]
        assert await wait_until(lambda: len(first.sessions.running_lanes(session_id)) == 1)
        running = first.sessions.running_lanes(session_id)[0]
        if hasattr(running.adapter, "harness_session_id"):
            running.adapter.harness_session_id = "mock-resume-1"
        else:
            running.adapter.harness_session_id = "mock-resume-1"
        checkpoint = await first.sessions.recovery.take_checkpoint(running, reason="restart e2e")
        assert checkpoint is not None
    finally:
        await first.stop()
        await close_all()

    second = await start_harness(root, monkeypatch=monkeypatch)
    try:
        result = await second.call("session.resume", session=session_id, reason="daemon restart")
        assert len(result["resumed"]) == 1
        assert result["resumed"][0]["harness_session_id"] == "mock-resume-1"
        assert await wait_until(lambda: len(second.sessions.running_lanes(session_id)) >= 1)
        events = await second.events(session_id)
        assert any(e["event_type"] == "recovery.session_resumed" for e in events)
    finally:
        await second.stop()
        await close_all()


async def test_daemon_restart_resumes_pending_negotiation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from openburrow.core.db.repository import Repository

    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    first = await start_harness(root, monkeypatch=monkeypatch)
    try:
        created = await first.create_session(
            lanes=[
                {"name": "alice", "harness": "mock"},
                {"name": "bob", "harness": "mock"},
            ]
        )
        session_id = created["id"]
        assert await wait_until(lambda: len(first.sessions.running_lanes(session_id)) == 2)
        lanes = await first.call("lane.status", session=session_id)
        alice = next(lane for lane in lanes if lane["name"] == "alice")
        bob = next(lane for lane in lanes if lane["name"] == "bob")
        exchange = NegotiationExchange(
            session_id=session_id,
            lane_a=alice["id"],
            lane_b=bob["id"],
            topic="overlap on src/shared.py",
            description="both lanes want src/shared.py",
            contested_refs=["src/shared.py"],
            max_exchanges=4,
        )
        exchange.add_move(
            lane_id=alice["id"],
            performative=Performative.PROPOSE,
            summary="I write src/shared.py first",
            refs=["src/shared.py"],
        )
        async with first.database.session() as db_session:
            await Repository(db_session).save(exchange)
            await db_session.commit()
        exchange_id = exchange.id
        assert exchange.outcome == NegotiationOutcome.PENDING
    finally:
        await first.stop()
        await close_all()

    second = await start_harness(root, monkeypatch=monkeypatch)
    try:
        result = await second.call("session.resume", session=session_id, reason="daemon restart")
        resumed = result["negotiations_resumed"]
        assert len(resumed) == 1
        assert resumed[0]["exchange_id"] == exchange_id
        assert resumed[0]["agreed"] is True
        assert resumed[0]["outcome"] == "agreed"
        async with second.database.session() as db_session:
            saved = await Repository(db_session).get(NegotiationExchange, exchange_id)
        assert saved is not None and saved.outcome == NegotiationOutcome.AGREED
        events = await second.events(session_id)
        assert any(e["event_type"] == "negotiation.resumed" for e in events)
    finally:
        await second.stop()
        await close_all()


async def test_brain_doc_handler_uses_live_crdt_projection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """crdt_enabled has a live consumer: brain.doc returns a Yjs update."""
    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    harness = await start_harness(root, monkeypatch=monkeypatch)
    try:
        created = await harness.create_session(lanes=[])
        session_id = created["id"]
        await harness.call(
            "brain.add",
            session=session_id,
            title="use uv",
            body="All python commands use uv run",
            confirmed_by="owner",
        )
        doc = await harness.call("brain.doc", session=session_id)
        assert doc["enabled"] is True and doc["available"] is True
        assert doc["update_b64"]
        assert doc["counts"]["brain"] >= 1
        assert any(
            "use uv" in str(entry.get("title")) for entry in doc["snapshot"]["brain"].values()
        )
        status = await harness.call("daemon.status")
        assert status["crdt"]["enabled"] is True
    finally:
        await harness.stop()
        await close_all()


async def test_single_session_four_family_chaos_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Item 253: kill, malformed output, hung approval and relay drop in one session."""
    import time

    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    # Put python (the mock adapter's spawn argv) in the high-risk tier so the
    # spawn actually goes through the approval gate that chaos hangs.
    (root / "openburrow.yaml").write_text(
        MINIMAL_CONFIG
        + "policy:\n  enforce: true\n  risk_tiers:\n    high: ['python.exe']\n    critical: ['rm -rf /']\n    medium: []\n    low: []\n",
        encoding="utf-8",
    )
    harness = await start_harness(
        root,
        monkeypatch=monkeypatch,
        chaos_enabled="true",
        chaos_kill_lane_after_s=30,
        chaos_malform_plan_output="true",
        chaos_hang_approval="true",
        chaos_drop_relay_messages="1.0",
        chaos_seed="7",
        approvals_timeout_s="1",
        policy_default_action="allow",
        relay_enabled="true",
        relay_url="ws://127.0.0.1:9/ws",
        relay_token="test-token",
        relay_workspace="chaos-room",
    )
    try:
        created = await harness.create_session(lanes=[], name="chaos-single-session")
        session_id = created["id"]
        # 1. Hung approval: the spawn blocks even past the 1s timeout, then a
        # human approval resumes it.
        lane_task = asyncio.create_task(
            harness.call(
                "lane.start",
                session=session_id,
                name="chaotic",
                harness="mock",
                role="implementer",
            )
        )
        approval_event = await wait_for_event(harness, session_id, "approval.awaiting", timeout=8)
        assert approval_event is not None
        approval_id = str((approval_event.get("payload") or {}).get("id") or "")
        assert approval_id
        await asyncio.sleep(1.4)
        pending = await harness.call("approvals.list", session=session_id)
        assert any(item["id"] == approval_id for item in pending), "hung approval timed out"
        await harness.call(
            "approvals.respond", approval=approval_id, by="chaos-oncall", note="recovered"
        )
        lane = await asyncio.wait_for(lane_task, timeout=8)
        assert lane["name"] == "chaotic"
        assert await wait_until(lambda: len(harness.sessions.running_lanes(session_id)) == 1)

        # 2. Malformed output: the pump corrupts the structured plan output and
        # the lane keeps running.
        await harness.call(
            "lane.prompt",
            session=session_id,
            lane="chaotic",
            prompt="apply the change",
        )
        malformed = None
        malformed_deadline = asyncio.get_running_loop().time() + 8
        while asyncio.get_running_loop().time() < malformed_deadline:
            events = await harness.events(session_id)
            malformed = next(
                (
                    event
                    for event in events
                    if event.get("event_type") == "lane.output.plan"
                    and "not valid json" in str(event.get("summary", ""))
                ),
                None,
            )
            if malformed is not None:
                break
            await asyncio.sleep(0.1)
        assert malformed is not None, "chaos corruption did not reach the bus"

        # 3. Relay drops: the chaos injector swallows outbound relay events, the
        # local session keeps working and the drop is counted.
        relay = harness.daemon.relay
        assert relay is not None
        assert await wait_until(lambda: relay.dropped_chaos > 0, timeout=8)
        assert (await harness.call("daemon.status"))["relay"]["dropped_chaos"] > 0

        # 4. Kill/restart: make the planned kill due now; the supervisor kills
        # the harness and the crash-restart policy brings it back.
        chaos = harness.daemon.chaos
        assert chaos is not None
        pause_event = next(
            iter(harness.sessions.running_lanes(session_id)),
            None,
        )
        assert pause_event is not None
        # Set the kill deadline in the past so the next heartbeat fires it.
        chaos.plan_for(pause_event.lane.id).kill_at_s = time.time() - 1
        deadline = asyncio.get_running_loop().time() + 20
        restarted = False
        while asyncio.get_running_loop().time() < deadline:
            events = await harness.events(session_id)
            if any(event.get("event_type") == "lane.restarted" for event in events):
                restarted = True
                break
            await asyncio.sleep(0.2)
        assert restarted, "chaos kill did not result in a lane restart"

        # Final proof of recovery: the restarted lane accepts another prompt and
        # the scripted scenario reflects all four families.
        events = await harness.events(session_id)
        before_seq = max((int(event.get("seq") or 0) for event in events), default=0)
        await harness.call(
            "lane.prompt",
            session=session_id,
            lane="chaotic",
            prompt="final work after recovery",
        )
        deadline = asyncio.get_running_loop().time() + 10
        recovered = False
        while asyncio.get_running_loop().time() < deadline:
            events = await harness.events(session_id)
            if any(
                event.get("event_type") == "lane.output.result"
                and int(event.get("seq") or 0) > before_seq
                for event in events
            ):
                recovered = True
                break
            await asyncio.sleep(0.2)
        assert recovered
        scenario = chaos.run_scripted_scenario()
        assert len(scenario) == 4
        assert not any(entry.startswith("no ") for entry in scenario)
        kinds = {item["kind"] for item in chaos.status()["recent"]}
        assert {"kill_lane", "malform_output"} <= kinds
    finally:
        await harness.stop()
        await close_all()


async def test_reel_export_event_offsets_and_lane_claims_projection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Items 156/221: exported timeline has real offsets and lane shows claims."""
    root = prepare_repo(tmp_path, monkeypatch=monkeypatch)
    harness = await start_harness(root, monkeypatch=monkeypatch, reel_enabled="true")
    try:
        created = await harness.create_session(
            lanes=[{"name": "alice", "harness": "mock"}], name="reel-offset-check"
        )
        session_id = str(created["id"])
        assert await wait_until(
            lambda: len(harness.sessions.running_lanes(session_id)) == 1, timeout=20
        )
        running = harness.sessions.running_lanes(session_id)[0]
        running.lane.metadata["claims"] = ["src/api/**"]
        await asyncio.sleep(0.35)
        await harness.call(
            "lane.prompt", session=session_id, lane="alice", prompt="apply the change"
        )
        assert await wait_for_event(harness, session_id, "lane.output.result", timeout=8)
        shown = await harness.call("session.show", session=session_id)
        lane_view = shown["running_lanes"][0]
        assert lane_view["claims"] == ["src/api/**"]
        assert lane_view["worktree"] == running.lane.worktree_path

        exported = await harness.call("reel.export", session=session_id)
        timeline_path = Path(exported["path"]) / "timeline.jsonl"
        entries = [
            json.loads(line)
            for line in timeline_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        offsets = [float(entry["t"]) for entry in entries]
        assert offsets == sorted(offsets)
        assert max(offsets) > 0.2, "all exported timeline events collapsed to t=0"
    finally:
        await harness.stop()
        await close_all()
