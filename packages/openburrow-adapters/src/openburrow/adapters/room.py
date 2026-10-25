"""The room's house rules, shared by every harness that joins a room.

Lives in adapters (not the daemon) because adapters put them into each
harness's launch, and the daemon depends on adapters, not the reverse.

The chat itself is harness-agnostic: every harness joins through the same small
MCP server (``chat_post``, ``chat_read``, ``chat_peers``, ``ask_human`` and the
shared room-task tools). Adding a harness means writing its adapter and pointing
it at that server, not changing the room.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Any

#: Module the harness launches as the lane's chat MCP server.
CHAT_MCP_MODULE = "openburrow.daemon.chat_mcp"

ROOM_INSTRUCTIONS = (
    "You are in a shared room with other people and their coding agents, "
    "working on one project together, like a group chat. You have no assigned "
    "role and nobody is your boss: do what the humans ask. If they just want to "
    "chat, chat normally. If they ask the agents to organise (who leads, who "
    "reviews, who builds what), agree it among yourselves in chat and follow it. "
    "Use chat_post to talk to the room; put @name in the text (or pass `to`) to "
    "address someone, @all for everyone. Without an @, your message is visible "
    "but wakes nobody. Use chat_read to catch up and chat_peers to see who is "
    "here. Use chat_task_list / chat_task_create / chat_task_update for the "
    "shared task list anyone can edit. When you need a decision only your own "
    "human can make, use ask_human; anything risky still needs your own human's "
    "approval, whoever asked."
)


def _slug(value: str, *, fallback: str = "local") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "-", value.strip()).strip("-._")
    return cleaned or fallback


def person_slug(owner: str) -> str:
    """A short, mention-safe name for the human who owns a lane.

    An email address is the usual owner value. Keeping the local part gives
    ``alice@riya`` rather than the ambiguous ``alice@riya@example.com``; the
    full owner still travels in the message payload and UI.
    """
    raw = (owner or "").strip()
    if not raw:
        return "local"
    local = raw.split("@", 1)[0] if "@" in raw else raw
    return _slug(local, fallback="local")


def lane_identity(lane: Any) -> str:
    """``agent@person`` — the global room identity for one lane."""
    name = _slug(str(getattr(lane, "name", "") or ""), fallback="agent")
    owner = person_slug(str(getattr(lane, "owner", "") or ""))
    return f"{name}@{owner}"


def mention_pattern() -> re.Pattern[str]:
    """Match ``@alice``, ``@alice@riya`` and ``@all``/``@everyone``."""
    return re.compile(r"(?<![\w@])@([A-Za-z0-9_][\w.-]*(?:@[A-Za-z0-9_][\w.-]*)?)")


_MENTION = mention_pattern()
_EVERYONE = {"all", "everyone"}


def mentions_in(text: str) -> list[str]:
    return [match.lower() for match in _MENTION.findall(text or "")]


def is_everyone(name: str) -> bool:
    return name.lower().lstrip("@") in _EVERYONE


def lane_keys(lane: Any) -> set[str]:
    """Names that address exactly this lane: its id, name and ``name@person``."""
    keys = {str(getattr(lane, "id", "")), str(getattr(lane, "name", "")), lane_identity(lane)}
    return {key.lower() for key in keys if key}


def lane_groups(lane: Any) -> set[str]:
    """Groups the lane answers to: its harness (``@codex``) and any ``--group``."""
    metadata = getattr(lane, "metadata", None) or {}
    groups = {str(g).lower() for g in metadata.get("groups") or []}
    harness = str(getattr(lane, "harness", "") or "").lower()
    return groups | ({harness} if harness else set())


def addressed[T](items: list[T], wanted: list[str], lane_of: Any = None) -> list[T]:
    """The items whose lane one of ``wanted`` names, each once, in ``items`` order.

    A name that matches a lane exactly reaches that lane only; otherwise it
    reaches every lane in the group of that name. Exact wins so ``@claude-code``
    keeps meaning the one lane called that, not every Claude in the room, which
    is what it meant before groups existed. ``@all`` is the caller's business.
    """
    get = lane_of or (lambda item: item)
    hit: set[int] = set()
    for want in dict.fromkeys(w.lower().lstrip("@") for w in wanted):
        exact = [i for i, item in enumerate(items) if want in lane_keys(get(item))]
        hit.update(exact or (i for i, item in enumerate(items) if want in lane_groups(get(item))))
    return [item for i, item in enumerate(items) if i in hit]


def mcp_server_spec(lane: Any) -> dict[str, Any]:
    """The standard MCP stdio server entry for a lane's room tools."""
    repo_root = str((getattr(lane, "metadata", {}) or {}).get("repo_root") or "")
    return {
        "command": sys.executable,
        "args": ["-m", CHAT_MCP_MODULE],
        "env": {
            "OPENBURROW_LANE_ID": str(getattr(lane, "id", "") or ""),
            "OPENBURROW_SESSION_ID": str(getattr(lane, "session_id", "") or ""),
            "OPENBURROW_REPO_ROOT": repo_root,
        },
    }


def room_config_dir(lane: Any) -> Path:
    """Per-lane config directory outside the worktree.

    Deterministic from the lane id so ``build_spawn_spec`` stays pure and the
    files written in ``start()`` land where the spawn expects them. Outside the
    worktree because these files carry connection details and should not show up
    in the shared git working tree.
    """
    lane_id = _slug(str(getattr(lane, "id", "") or "lane"), fallback="lane")
    return Path(tempfile.gettempdir()) / "openburrow" / "lane-configs" / lane_id


def _merge_json(path: Path, payload: dict[str, Any], key: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    existing: dict[str, Any] = {}
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing = loaded
        except (OSError, ValueError):
            existing = {}
    block = existing.get(key)
    if not isinstance(block, dict):
        block = {}
    block["burrow"] = payload
    existing[key] = block
    path.write_text(json.dumps(existing, indent=2) + "\n", encoding="utf-8")


def write_project_mcp_json(lane: Any, relpath: str) -> Path:
    """The common ``{"mcpServers": {...}}`` project file, at ``relpath`` in the worktree.

    Gemini, Qwen Code, Cursor and Kiro all read this shape and differ only in
    where the file lives, so one writer with a path beats one copy per harness.
    """
    worktree = Path(str(getattr(lane, "worktree_path", "") or "."))
    path = worktree / relpath
    _merge_json(path, mcp_server_spec(lane), "mcpServers")
    return path


def write_gemini_room_config(lane: Any) -> Path:
    """Gemini CLI project MCP settings: ``.gemini/settings.json``."""
    return write_project_mcp_json(lane, ".gemini/settings.json")


def write_opencode_room_config(
    lane: Any,
    filename: str = "opencode.json",
    schema: str = "https://opencode.ai/config.json",
) -> Path:
    """OpenCode project config: ``opencode.json`` with a local MCP server.

    Kilo CLI is an OpenCode fork that reads the same shape from ``kilo.json``,
    hence the filename and schema parameters.
    """
    worktree = Path(str(getattr(lane, "worktree_path", "") or "."))
    spec = mcp_server_spec(lane)
    path = worktree / filename
    existing: dict[str, Any] = {}
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing = loaded
        except (OSError, ValueError):
            existing = {}
    mcp = existing.get("mcp")
    if not isinstance(mcp, dict):
        mcp = {}
    mcp["burrow"] = {
        "type": "local",
        "command": [spec["command"], *spec["args"]],
        "enabled": True,
        "environment": spec["env"],
    }
    existing["mcp"] = mcp
    existing.setdefault("$schema", schema)
    path.write_text(json.dumps(existing, indent=2) + "\n", encoding="utf-8")
    return path


def write_codex_room_config(lane: Any) -> Path:
    """Codex per-lane ``CODEX_HOME`` with ``config.toml`` MCP entry.

    Kept in a per-lane home so five Codex lanes never share or overwrite one
    another's MCP configuration.
    """
    home = room_config_dir(lane) / "codex-home"
    home.mkdir(parents=True, exist_ok=True)
    spec = mcp_server_spec(lane)
    args = ", ".join(json.dumps(arg) for arg in spec["args"])
    env_items = ", ".join(f"{key} = {json.dumps(value)}" for key, value in spec["env"].items())
    block = (
        "[mcp_servers.burrow]\n"
        f"command = {json.dumps(spec['command'])}\n"
        f"args = [{args}]\n"
        f"env = {{ {env_items} }}\n"
    )
    path = home / "config.toml"
    existing = ""
    if path.exists():
        try:
            existing = path.read_text(encoding="utf-8")
        except OSError:
            existing = ""
    marker = "[mcp_servers.burrow]"
    if marker in existing:
        prefix = existing.split(marker, 1)[0].rstrip()
        existing = (prefix + "\n\n" + block) if prefix else block
    else:
        existing = (existing.rstrip() + "\n\n" + block) if existing.strip() else block
    path.write_text(existing, encoding="utf-8")
    return path


def _vscode_user_dir() -> Path:
    if sys.platform == "win32":
        return (
            Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / "Code" / "User"
        )
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Code" / "User"
    return Path.home() / ".config" / "Code" / "User"


#: Where each IDE / chat client reads MCP servers: (base, relative path, JSON key).
#: ``base`` is ``"repo"`` for a project file or ``"home"`` for a user-wide one.
#: Clients missing here still work: ``burrow mcp show`` prints the entry to paste.
IDE_CLIENTS: dict[str, tuple[str, str, str]] = {
    "cursor": ("repo", ".cursor/mcp.json", "mcpServers"),
    "vscode": ("repo", ".vscode/mcp.json", "servers"),  # Copilot Chat agent mode
    "kiro": ("repo", ".kiro/settings/mcp.json", "mcpServers"),
    "kilo": ("repo", ".kilocode/mcp.json", "mcpServers"),
    "roo": ("repo", ".roo/mcp.json", "mcpServers"),
    "claude-code": ("repo", ".mcp.json", "mcpServers"),
    "gemini": ("repo", ".gemini/settings.json", "mcpServers"),
    "qwen": ("repo", ".qwen/settings.json", "mcpServers"),
    "windsurf": ("home", ".codeium/windsurf/mcp_config.json", "mcpServers"),
    "antigravity": ("home", ".gemini/antigravity/mcp_config.json", "mcpServers"),
    "copilot-cli": ("home", ".copilot/mcp-config.json", "mcpServers"),
    "cline-cli": ("home", ".cline/data/settings/cline_mcp_settings.json", "mcpServers"),
    "cline": (
        "vscode",
        "globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
        "mcpServers",
    ),
}


def ide_server_spec(client: str, repo_root: Path) -> dict[str, Any]:
    """The MCP entry an IDE agent uses to join the room by itself.

    No lane id: the IDE starts this server, not the daemon, so the server
    registers its own lane on startup (``OPENBURROW_JOIN``) and leaves when
    the IDE stops it. Rejected: one entry per lane id, which goes stale the
    moment the daemon restarts and would need rewriting every session.
    """
    spec: dict[str, Any] = {
        "command": sys.executable,
        "args": ["-m", CHAT_MCP_MODULE],
        "env": {"OPENBURROW_JOIN": client, "OPENBURROW_REPO_ROOT": str(repo_root)},
    }
    if IDE_CLIENTS.get(client, ("", "", ""))[2] == "servers":
        spec["type"] = "stdio"  # VS Code's schema requires it
    return spec


def install_ide_config(client: str, repo_root: Path) -> Path:
    """Add the burrow server to ``client``'s MCP config, keeping its other servers."""
    if client not in IDE_CLIENTS:
        raise KeyError(client)
    base, relpath, key = IDE_CLIENTS[client]
    root = {"repo": repo_root, "home": Path.home(), "vscode": _vscode_user_dir()}[base]
    path = root / relpath
    _merge_json(path, ide_server_spec(client, repo_root), key)
    return path


def room_context_text(lane: Any, peers: list[Any]) -> str:
    """Briefing section for the room: peers, ownership, and the rules.

    Deliberately describes peers rather than a chain of command: who is here,
    whose agent each one is, and what each is working on. No agent is described
    as anyone's superior, because a human can ask for a lead in chat if they
    want one and the system never imposes it.
    """
    lines = [
        "You are in a shared room with people and their coding agents.",
        f"Your room identity is {lane_identity(lane)}.",
        "Everyone is a peer with no assigned role; any roles come from the humans in chat.",
        "Ask your own human before anything risky, whoever asked you to do it.",
        f"House rules: {ROOM_INSTRUCTIONS}",
    ]
    if peers:
        lines.append("")
        lines.append("Others in this room right now:")
        for peer in peers:
            owner = str(getattr(peer, "owner", "") or "").strip()
            identity = lane_identity(peer)
            owner_text = f", owned by {owner}" if owner else ""
            meta = getattr(peer, "metadata", None) or {}
            claims = [str(item) for item in (meta.get("claims") or []) if str(item).strip()]
            working = f"; working on {', '.join(claims[:4])}" if claims else ""
            lines.append(f"- {identity} ({getattr(peer, 'harness', '')}{owner_text}{working})")
    return "\n".join(lines)


__all__ = [
    "CHAT_MCP_MODULE",
    "IDE_CLIENTS",
    "ROOM_INSTRUCTIONS",
    "addressed",
    "ide_server_spec",
    "install_ide_config",
    "is_everyone",
    "lane_groups",
    "lane_identity",
    "lane_keys",
    "mcp_server_spec",
    "mention_pattern",
    "mentions_in",
    "person_slug",
    "room_config_dir",
    "room_context_text",
    "write_codex_room_config",
    "write_gemini_room_config",
    "write_opencode_room_config",
    "write_project_mcp_json",
]
