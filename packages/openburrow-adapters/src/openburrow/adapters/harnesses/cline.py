"""Cline CLI (``cline``) adapter.

Cline reads MCP servers only from one user-wide file, with no project file and
no per-run flag. Writing a lane's id into that file would leak into every
other Cline the user runs, and pointing ``CLINE_DIR`` at a per-lane directory
would log the user out. So this adapter does not write room config: room
messages are still typed into Cline's prompt, and ``burrow mcp install
cline-cli`` gives it the chat tools to answer, under its own identity.
"""

from __future__ import annotations

from openburrow.adapters.harnesses.generic import GenericCliAdapter


class ClineAdapter(GenericCliAdapter):
    name = "cline"
    description = "Cline CLI. Chat tools via `burrow mcp install cline-cli`."
    binary = "cline"
    binary_env = "CLINE_BIN"
    docs_url = "https://docs.cline.bot/cline-cli/overview"
    mcp_native: bool = True
    credential_env: tuple[str, ...] = (
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "OPENROUTER_API_KEY",
    )


__all__ = ["ClineAdapter"]
