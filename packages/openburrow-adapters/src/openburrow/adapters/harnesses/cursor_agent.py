"""Cursor CLI (``cursor-agent``) adapter.

Joins the room through ``.cursor/mcp.json`` in the worktree, the same project
file the Cursor editor reads. Rejected: a per-lane global config, because the
CLI has no flag to point at one and the user's own ``~/.cursor/mcp.json`` is
theirs, not ours.
"""

from __future__ import annotations

from openburrow.adapters.harnesses.generic import GenericCliAdapter


class CursorAgentAdapter(GenericCliAdapter):
    name = "cursor-agent"
    description = "Cursor CLI agent (cursor-agent), MCP-native."
    binary = "cursor-agent"
    binary_env = "CURSOR_AGENT_BIN"
    docs_url = "https://cursor.com/docs/cli/overview"
    mcp_native: bool = True
    credential_env: tuple[str, ...] = ("CURSOR_API_KEY",)

    async def prepare_room(self, lane: object) -> None:
        from openburrow.adapters.room import write_project_mcp_json

        write_project_mcp_json(lane, ".cursor/mcp.json")


__all__ = ["CursorAgentAdapter"]
