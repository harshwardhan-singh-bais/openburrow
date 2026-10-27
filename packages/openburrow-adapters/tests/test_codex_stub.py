"""Phase 0: Codex contract stub test.

Codex is not installed on the machine this adapter was written on, so the
``--json`` wire format is *assumed* (see the module docstring in ``codex.py``).
This test pins the adapter to a stand-in that speaks that assumed contract, so
the envelope unwrapping, frame classification, terminal frame and approval
detection are all exercised without the real binary.

What this does **not** prove: that the real Codex CLI emits this exact envelope.
Running against the real binary is still required before trusting the field
names; until then the assumption is marked where it lives.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

from openburrow.adapters.base import SpawnSpec
from openburrow.adapters.harnesses.codex import CodexAdapter
from openburrow.core.config.settings import Settings
from openburrow.core.models import Lane

STUB = Path(__file__).with_name("codex_stub.py")
TIMEOUT_S = 30


class CodexStubProbe(CodexAdapter):
    """The real adapter pointed at a pipe-speaking stub instead of ``codex``."""

    binary = sys.executable
    base_args: tuple[str, ...] = ("-u", str(STUB))

    def build_spawn_spec(self, lane: Lane) -> SpawnSpec:
        spec = super().build_spawn_spec(lane)
        # The stub speaks on stdin/stdout pipes; a PTY is not needed to pin the
        # JSON contract and would make this test platform-dependent.
        spec.use_pty = False
        return spec


def make_lane(tmp_path: Path) -> Lane:
    return Lane(
        name="codex-one",
        harness="codex",
        session_id="sess_codex",
        worktree_path=str(tmp_path),
        metadata={"repo_root": str(tmp_path)},
    )


async def read_until_terminal(adapter: CodexAdapter) -> list:
    seen = []
    async with asyncio.timeout(TIMEOUT_S):
        async for output in adapter.read_output():
            seen.append(output)
            if output.terminal:
                return seen
    return seen


@pytest.mark.unit
class TestSpawnContract:
    def test_spawn_spec_is_json_mode_with_codex_guardrails(self, tmp_path: Path) -> None:
        spec = CodexAdapter(Settings()).build_spawn_spec(make_lane(tmp_path))
        assert "--json" in spec.command
        assert "--sandbox" in spec.command and "workspace-write" in spec.command
        assert "--ask-for-approval" in spec.command
        assert spec.env.get("CODEX_HOME", "").endswith("codex-home")


@pytest.mark.integration
class TestEnvelopeContract:
    async def test_prompt_gets_a_parsed_reply_and_terminal_frame(self, tmp_path: Path) -> None:
        lane = make_lane(tmp_path)
        adapter = CodexStubProbe(Settings(), lane=lane)
        await adapter.start(lane)
        try:
            await adapter.send_prompt(lane, "hello codex")
            seen = await read_until_terminal(adapter)
        finally:
            await adapter.stop(timeout=5)
        assert any("echo: hello codex" in o.text and o.kind == "result" for o in seen), (
            f"agent_message frame did not surface; got {[(o.kind, o.text) for o in seen]}"
        )
        terminal = [o for o in seen if o.terminal]
        assert terminal, "task_complete must end the turn"
        assert any("done: hello codex" in o.text for o in terminal)

    async def test_approval_request_is_classified_not_prose(self, tmp_path: Path) -> None:
        lane = make_lane(tmp_path)
        adapter = CodexStubProbe(Settings(), lane=lane)
        await adapter.start(lane)
        try:
            await adapter.send_prompt(lane, "APPROVE delete the build dir")
            seen = []
            async with asyncio.timeout(TIMEOUT_S):
                async for output in adapter.read_output():
                    seen.append(output)
                    if (output.data or {}).get("openburrow:requiresApproval"):
                        break
        finally:
            await adapter.stop(timeout=5)
        flagged = [o for o in seen if (o.data or {}).get("openburrow:requiresApproval")]
        assert flagged, "the approval frame must be flagged for the bus"
        assert flagged[0].kind == "status"
