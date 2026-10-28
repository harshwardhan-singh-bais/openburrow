"""The seven CLI harnesses and the IDE join path all reach the burrow MCP server."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from openburrow.adapters import room
from openburrow.adapters.registry import build_registry
from openburrow.core.config import Settings
from openburrow.core.models import Lane


def make_lane(tmp_path: Path, harness: str) -> Lane:
    return Lane(name="a", harness=harness, session_id="sess_x", worktree_path=str(tmp_path))


@pytest.mark.parametrize(
    ("harness", "relpath", "key"),
    [
        ("cursor-agent", ".cursor/mcp.json", "mcpServers"),
        ("qwen", ".qwen/settings.json", "mcpServers"),
        ("kiro", ".kiro/settings/mcp.json", "mcpServers"),
        ("kilo", "kilo.json", "mcp"),
    ],
)
async def test_project_file_harnesses_write_the_room(
    tmp_path: Path, harness: str, relpath: str, key: str
) -> None:
    lane = make_lane(tmp_path, harness)
    adapter = build_registry(Settings()).create(harness, lane=lane)
    await adapter.prepare_room(lane)
    server = json.loads((tmp_path / relpath).read_text(encoding="utf-8"))[key]["burrow"]
    assert room.CHAT_MCP_MODULE in json.dumps(server)
    assert lane.id in json.dumps(server)


@pytest.mark.parametrize(
    ("harness", "flag"), [("copilot", "--additional-mcp-config"), ("amp", "--mcp-config")]
)
def test_flag_harnesses_pass_the_room_inline(tmp_path: Path, harness: str, flag: str) -> None:
    lane = make_lane(tmp_path, harness)
    spec = build_registry(Settings()).create(harness, lane=lane).build_spawn_spec(lane)
    config = spec.command[spec.command.index(flag) + 1]
    assert room.CHAT_MCP_MODULE in config
    assert lane.id in config
    assert not list(tmp_path.iterdir())  # build_spawn_spec stays pure


@pytest.mark.parametrize(
    "alias",
    ["cursor", "copilot-cli", "ampcode", "qwen-code", "kilocode", "kiro-cli", "cline-cli", "ide"],
)
def test_aliases_resolve(alias: str) -> None:
    assert build_registry(Settings()).resolve(alias) is not None


def test_ide_install_keeps_other_servers(tmp_path: Path) -> None:
    path = tmp_path / ".cursor" / "mcp.json"
    path.parent.mkdir()
    path.write_text(json.dumps({"mcpServers": {"mine": {"command": "x"}}}), encoding="utf-8")
    assert room.install_ide_config("cursor", tmp_path) == path
    servers = json.loads(path.read_text(encoding="utf-8"))["mcpServers"]
    assert servers["mine"] == {"command": "x"}
    assert servers["burrow"]["env"] == {
        "OPENBURROW_JOIN": "cursor",
        "OPENBURROW_REPO_ROOT": str(tmp_path),
    }


def test_vscode_uses_its_own_key_and_a_stdio_type(tmp_path: Path) -> None:
    path = room.install_ide_config("vscode", tmp_path)
    server = json.loads(path.read_text(encoding="utf-8"))["servers"]["burrow"]
    assert server["type"] == "stdio"


def _lane(name: str, harness: str, groups: list[str] | None = None) -> Lane:
    lane = Lane(name=name, harness=harness, session_id="s")
    lane.metadata = {"groups": groups or []}
    return lane


def test_group_mentions_reach_every_member_but_exact_names_win() -> None:
    c1 = _lane("claude-code", "claude-code", ["frontend"])
    c2 = _lane("claude-code-2", "claude-code")
    oc = _lane("opencode-1", "opencode", ["frontend"])
    lanes = [c1, c2, oc]
    assert room.addressed(lanes, ["frontend"]) == [c1, oc]
    assert room.addressed(lanes, ["opencode"]) == [oc]  # harness is a group
    assert room.addressed(lanes, ["claude-code"]) == [c1]  # an exact name beats the group
    assert room.addressed(lanes, ["nobody"]) == []
