"""Kiro CLI (``kiro-cli``) adapter.

Joins the room through the workspace file ``.kiro/settings/mcp.json``, which
Kiro merges over the user's own and lets win. Kiro signs in through the
browser, so there is no API key to grant.
"""

from __future__ import annotations

from openburrow.adapters.harnesses.generic import GenericCliAdapter


class KiroAdapter(GenericCliAdapter):
    name = "kiro"
    description = "Kiro CLI by AWS, MCP-native."
    binary = "kiro-cli"
    binary_env = "KIRO_CLI_BIN"
    docs_url = "https://kiro.dev/docs/cli/"
    mcp_native: bool = True

    async def prepare_room(self, lane: object) -> None:
        from openburrow.adapters.room import write_project_mcp_json

        write_project_mcp_json(lane, ".kiro/settings/mcp.json")


__all__ = ["KiroAdapter"]
