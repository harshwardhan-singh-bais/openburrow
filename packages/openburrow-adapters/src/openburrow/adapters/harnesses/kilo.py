"""Kilo Code CLI (``kilo``) adapter.

The Kilo CLI is an OpenCode fork, so it joins the room through the OpenCode
config shape written to ``kilo.json`` instead of ``opencode.json``.
"""

from __future__ import annotations

from openburrow.adapters.harnesses.generic import GenericCliAdapter


class KiloAdapter(GenericCliAdapter):
    name = "kilo"
    description = "Kilo Code CLI (OpenCode fork), MCP-native."
    binary = "kilo"
    binary_env = "KILO_BIN"
    docs_url = "https://kilo.ai/docs/cli"
    mcp_native: bool = True
    credential_env: tuple[str, ...] = (
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "OPENROUTER_API_KEY",
    )

    async def prepare_room(self, lane: object) -> None:
        from openburrow.adapters.room import write_opencode_room_config

        write_opencode_room_config(lane, "kilo.json", "https://app.kilo.ai/config.json")


__all__ = ["KiloAdapter"]
