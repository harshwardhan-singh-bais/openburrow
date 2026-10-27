"""Phase 0: OpenCode replies — the stub-server contract test.

The prompt reached ``opencode serve`` and no reply ever came back. Two defects
lived in the poller, and this test pins the contract that fixes both:

1. OpenCode creates the assistant message immediately with an empty ``parts``
   list and fills it on a later poll. Marking the message id seen on the first
   empty poll meant the real text (same id, later poll) was skipped forever.
2. The payload shape is ``{"info": {...}, "parts": [...]}`` under ``/session/{id}``,
   and the adapter now tracks a content signature per message id instead of
   trusting the id alone.

The stub is ``opencode_stub_server.py``; no real OpenCode binary or API key is
needed, so this runs in CI on every platform.
"""

from __future__ import annotations

import asyncio
import socket
import sys
from pathlib import Path

import pytest

from openburrow.adapters.base import SpawnSpec
from openburrow.adapters.harnesses.opencode import _FALLBACK_PORT_RANGE, OpenCodeAdapter
from openburrow.adapters.room import (
    write_codex_room_config,
    write_gemini_room_config,
    write_opencode_room_config,
)
from openburrow.core.config.settings import Settings
from openburrow.core.models import Lane

STUB = Path(__file__).with_name("opencode_stub_server.py")
TIMEOUT_S = 30


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


class OpenCodeStubProbe(OpenCodeAdapter):
    """The real adapter, with ``opencode serve`` replaced by the stub script."""

    def build_spawn_spec(self, lane: Lane) -> SpawnSpec:
        spec = super().build_spawn_spec(lane)
        port = spec.command[spec.command.index("--port") + 1]
        spec.command = [sys.executable, "-u", str(STUB), "serve", "--port", port]
        return spec


def make_lane(tmp_path: Path, *, port: int = 0) -> Lane:
    metadata: dict[str, object] = {"repo_root": str(tmp_path)}
    if port:
        metadata["lane_port"] = port
    return Lane(
        name="alice",
        harness="opencode",
        session_id="sess_opencode",
        worktree_path=str(tmp_path),
        metadata=metadata,
    )


@pytest.mark.unit
class TestLanePort:
    def test_assigned_port_is_used_for_argv_and_url(self, tmp_path: Path) -> None:
        """A daemon-assigned port is authoritative for spawn and probe alike."""
        port = _free_port()
        lane = make_lane(tmp_path, port=port)
        adapter = OpenCodeAdapter(Settings())
        command = adapter.build_spawn_spec(lane).command
        assert command[command.index("--port") + 1] == str(port)
        assert adapter.lane_server_url(lane).endswith(f":{port}")

    def test_fallback_space_is_wide(self, tmp_path: Path) -> None:
        """Without an assigned port two lane ids must not collide in a 100-port box."""
        adapter = OpenCodeAdapter(Settings())
        base = adapter.own_server_port_base
        ports = {adapter._server_port_for(make_lane(tmp_path)) for _ in range(50)}
        assert len(ports) == 50
        assert all(base < port <= base + _FALLBACK_PORT_RANGE for port in ports)


@pytest.mark.unit
class TestRoomConfigWriters:
    def test_opencode_gemini_and_codex_configs_point_at_chat_mcp(self, tmp_path: Path) -> None:
        import json

        lane = make_lane(tmp_path)
        lane.metadata["repo_root"] = str(tmp_path)
        opencode = json.loads(write_opencode_room_config(lane).read_text(encoding="utf-8"))
        server = opencode["mcp"]["burrow"]
        assert server["command"][-1] == "openburrow.daemon.chat_mcp"
        assert server["environment"]["OPENBURROW_LANE_ID"] == lane.id

        gemini = json.loads(write_gemini_room_config(lane).read_text(encoding="utf-8"))
        assert gemini["mcpServers"]["burrow"]["args"][-1] == "openburrow.daemon.chat_mcp"

        codex = write_codex_room_config(lane).read_text(encoding="utf-8")
        assert "[mcp_servers.burrow]" in codex
        assert "openburrow.daemon.chat_mcp" in codex


@pytest.mark.integration
class TestOpenCodeReplies:
    async def test_prompt_gets_a_reply_after_the_empty_first_poll(self, tmp_path: Path) -> None:
        port = _free_port()
        lane = make_lane(tmp_path, port=port)
        settings = Settings(opencode_server_url=f"http://127.0.0.1:{port}")
        adapter = OpenCodeStubProbe(settings, lane=lane)
        await adapter.start(lane)
        try:
            assert adapter._server_mode, "the stub server should have been detected"
            await adapter.send_prompt(lane, "hello opencode")
            seen = []
            async with asyncio.timeout(TIMEOUT_S):
                async for output in adapter.read_output():
                    seen.append(output)
                    if output.terminal:
                        break
            assert any("echo: hello opencode" in output.text for output in seen), (
                f"no reply reached the adapter; got {[o.text for o in seen]}"
            )
        finally:
            await adapter.stop(timeout=5)
