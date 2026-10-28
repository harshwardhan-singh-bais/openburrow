"""GitHub Copilot CLI (``copilot``) adapter.

Joins the room with ``--additional-mcp-config`` as inline JSON. Inline rather
than a file so ``build_spawn_spec`` stays pure, and session-scoped so the
user's ``~/.copilot/mcp-config.json`` is never touched.
"""

from __future__ import annotations

import json

from openburrow.adapters.base import SpawnSpec
from openburrow.adapters.harnesses.generic import GenericCliAdapter
from openburrow.core.models import Lane


class CopilotAdapter(GenericCliAdapter):
    name = "copilot"
    description = "GitHub Copilot CLI, MCP-native."
    binary = "copilot"
    binary_env = "COPILOT_CLI_BIN"
    docs_url = "https://docs.github.com/en/copilot/how-tos/copilot-cli"
    mcp_native: bool = True
    credential_env: tuple[str, ...] = ("COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN")

    def build_spawn_spec(self, lane: Lane) -> SpawnSpec:
        from openburrow.adapters.room import mcp_server_spec

        spec = super().build_spawn_spec(lane)
        server = {"type": "local", "tools": ["*"], **mcp_server_spec(lane)}
        config = json.dumps({"mcpServers": {"burrow": server}})
        spec.command.extend(["--additional-mcp-config", config])
        return spec


__all__ = ["CopilotAdapter"]
