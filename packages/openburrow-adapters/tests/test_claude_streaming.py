"""Claude Code lanes on the streaming pipe transport.

Regression for "Claude Code lane crashes on Windows": every lane exited 1 at
once and every prompt then failed with ``Pty is closed``. Two defects:

1. ``base_env`` passed only PATH/HOME/TERM. Claude Code is a Bun binary and on
   Windows exits 1 without ``SystemRoot``. The exit reason went to stderr, which
   was piped and never read, so the crash said only "exited with code 1".
2. Even with the environment fixed, ``--output-format stream-json`` without
   ``-p`` opens the interactive TUI. The prompt typed into it was never
   answered and no frame came out.

The stub mirrors the real CLI's contract (see claude_stream_stub.py), so these
run without an API key on every platform.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

from openburrow.adapters.base import WINDOWS_PLUMBING_ENV
from openburrow.adapters.harnesses.claude_code import ClaudeCodeAdapter
from openburrow.core.config.settings import Settings
from openburrow.core.models import Lane

STUB = Path(__file__).with_name("claude_stream_stub.py")
TIMEOUT_S = 30


class ClaudeStreamProbe(ClaudeCodeAdapter):
    """The real adapter, pointed at the stub instead of ``claude``."""

    binary = sys.executable
    base_args: tuple[str, ...] = ("-u", str(STUB))


def make_lane(tmp_path: Path, **metadata: object) -> Lane:
    return Lane(
        name="alice",
        harness="claude-code",
        session_id="sess_stream",
        worktree_path=str(tmp_path),
        metadata=dict(metadata),
    )


async def next_result(adapter: ClaudeCodeAdapter) -> list:
    """Read frames until one turn's ``result`` arrives."""
    seen = []
    async with asyncio.timeout(TIMEOUT_S):
        async for output in adapter.read_output():
            seen.append(output)
            if (output.data or {}).get("type") == "result":
                return seen
    return seen


class TestSpawnSpec:
    def test_print_mode_with_streaming_input(self, tmp_path: Path) -> None:
        spec = ClaudeCodeAdapter(Settings()).build_spawn_spec(make_lane(tmp_path))
        args = spec.command[1:]
        assert "-p" in args, "without -p Claude Code opens its TUI and never answers"
        assert args[args.index("--input-format") + 1] == "stream-json"
        assert args[args.index("--output-format") + 1] == "stream-json"
        assert "--verbose" in args
        assert spec.use_pty is False, "stream-json is JSON lines; a PTY mangles them"

    def test_default_permission_mode_is_accept_edits(self, tmp_path: Path) -> None:
        spec = ClaudeCodeAdapter(Settings()).build_spawn_spec(make_lane(tmp_path))
        args = spec.command
        assert args[args.index("--permission-mode") + 1] == "acceptEdits"
        assert "--dangerously-skip-permissions" not in args

    def test_template_permission_mode_wins(self, tmp_path: Path) -> None:
        lane = make_lane(tmp_path, extra_args=["--permission-mode", "plan"])
        args = ClaudeCodeAdapter(Settings()).build_spawn_spec(lane).command
        assert args.count("--permission-mode") == 1
        assert args[args.index("--permission-mode") + 1] == "plan"

    @pytest.mark.skipif(not sys.platform.startswith("win"), reason="Windows-only env")
    def test_windows_lane_env_carries_system_root(self, tmp_path: Path) -> None:
        env = ClaudeCodeAdapter(Settings()).build_spawn_spec(make_lane(tmp_path)).env
        assert env.get("SYSTEMROOT"), "Claude Code exits 1 without SystemRoot on Windows"
        for key in ("APPDATA", "USERPROFILE", "TEMP"):
            assert key in env

    def test_plumbing_list_holds_no_credentials(self) -> None:
        from openburrow.adapters.base import is_credential_key

        assert not [k for k in WINDOWS_PLUMBING_ENV if is_credential_key(k)]


class TestRoundTrip:
    async def test_two_turns_in_one_process(self, tmp_path: Path) -> None:
        lane = make_lane(tmp_path)
        adapter = ClaudeStreamProbe(Settings(), lane=lane)
        await adapter.start(lane)
        try:
            await adapter.send_prompt(lane, "first")
            first = await next_result(adapter)
            assert adapter.is_running, "the lane must survive its first turn"
            await adapter.send_prompt(lane, "second")
            second = await next_result(adapter)
        finally:
            await adapter.stop(timeout=5)
        assert any("echo: first" in str(o.data) for o in first)
        assert any("echo: second" in str(o.data) for o in second)

    @pytest.mark.skipif(not sys.platform.startswith("win"), reason="Windows-only env")
    async def test_crash_reason_is_captured_from_stderr(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Reproduce the original crash and check the reason survives it."""
        monkeypatch.delenv("SYSTEMROOT", raising=False)
        lane = make_lane(tmp_path)
        adapter = ClaudeStreamProbe(Settings(), lane=lane)
        await adapter.start(lane)
        async with asyncio.timeout(TIMEOUT_S):
            while adapter.is_running:  # noqa: ASYNC110 -- polling a child process; no event exists
                await asyncio.sleep(0.1)
            while not adapter.stderr_tail:  # noqa: ASYNC110 -- filled by a reader task
                await asyncio.sleep(0.05)
        assert adapter.returncode == 1
        assert "SystemRoot" in adapter.stderr_tail[-1]


class TestAllowedTools:
    def test_test_runners_allowed_but_not_a_general_shell(self, tmp_path: Path) -> None:
        args = ClaudeCodeAdapter(Settings()).build_spawn_spec(make_lane(tmp_path)).command
        tools = args[args.index("--allowedTools") + 1 : args.index("--permission-mode")]
        assert "Bash(python -m pytest:*)" in tools
        assert "Bash" not in tools and "Bash(*)" not in tools

    def test_template_allowed_tools_replace_the_default(self, tmp_path: Path) -> None:
        lane = make_lane(tmp_path, extra_args=["--allowedTools", "Read"])
        args = ClaudeCodeAdapter(Settings()).build_spawn_spec(lane).command
        assert args.count("--allowedTools") == 1


class TestOpenCodeServerUrl:
    def test_probe_url_matches_the_spawned_port(self, tmp_path: Path) -> None:
        """The client must talk to the port the spawn told OpenCode to use."""
        from openburrow.adapters.harnesses.opencode import OpenCodeAdapter

        lane = make_lane(tmp_path)
        adapter = OpenCodeAdapter(Settings())
        command = adapter.build_spawn_spec(lane).command
        port = command[command.index("--port") + 1]
        assert adapter.lane_server_url(lane).endswith(f":{port}")


class TestSpawnResolvesPathext:
    @pytest.mark.skipif(not sys.platform.startswith("win"), reason="PATHEXT is Windows-only")
    async def test_bare_name_resolves_to_a_cmd_shim(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """npm installs CLIs as .cmd shims; CreateProcess alone cannot find them."""
        shim = tmp_path / "fakeharness.cmd"
        shim.write_text("@echo off\r\nexit /b 0\r\n")
        monkeypatch.setenv("PATH", f"{tmp_path};{__import__('os').environ['PATH']}")

        class Shim(ClaudeCodeAdapter):
            binary = "fakeharness"
            base_args = ()
            structured_args = ()

            def _streaming(self) -> bool:
                return False

        lane = make_lane(tmp_path)
        adapter = Shim(Settings(), lane=lane)
        spec = adapter.prepare_spawn_spec(lane)
        spec.use_pty = False
        await adapter.start(lane, spec=spec)
        try:
            assert spec.command[0].lower().endswith("fakeharness.cmd")
        finally:
            await adapter.stop(timeout=5)


class TestRoomJoin:
    def test_lane_joins_the_room_over_mcp(self, tmp_path: Path) -> None:
        import json

        lane = make_lane(tmp_path, repo_root="C:/repo")
        args = ClaudeCodeAdapter(Settings()).build_spawn_spec(lane).command
        config = json.loads(args[args.index("--mcp-config") + 1])
        server = config["mcpServers"]["burrow"]
        assert server["args"][-1] == "openburrow.daemon.chat_mcp"
        assert server["env"]["OPENBURROW_LANE_ID"] == lane.id
        assert server["env"]["OPENBURROW_REPO_ROOT"] == "C:/repo"
        assert "mcp__burrow" in args
        rules = args[args.index("--append-system-prompt") + 1]
        assert "alice" in rules and "approval" in rules

    def test_template_tool_list_keeps_the_chat_tools(self, tmp_path: Path) -> None:
        lane = make_lane(tmp_path, extra_args=["--allowedTools", "Read"])
        args = ClaudeCodeAdapter(Settings()).build_spawn_spec(lane).command
        i = args.index("--allowedTools")
        assert args[i + 1] == "mcp__burrow" and "Read" in args[i + 1 :]
