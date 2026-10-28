"""Qwen Code (``qwen``) adapter.

Qwen Code is a Gemini CLI fork and reads MCP servers from the same shape of
project file, at ``.qwen/settings.json``.
"""

from __future__ import annotations

from openburrow.adapters.harnesses.generic import GenericCliAdapter


class QwenCodeAdapter(GenericCliAdapter):
    name = "qwen"
    description = "Qwen Code CLI (Gemini CLI fork), MCP-native."
    binary = "qwen"
    binary_env = "QWEN_CODE_BIN"
    docs_url = "https://qwenlm.github.io/qwen-code-docs/"
    mcp_native: bool = True
    credential_env: tuple[str, ...] = ("DASHSCOPE_API_KEY", "OPENAI_API_KEY")

    async def prepare_room(self, lane: object) -> None:
        from openburrow.adapters.room import write_project_mcp_json

        write_project_mcp_json(lane, ".qwen/settings.json")


__all__ = ["QwenCodeAdapter"]
