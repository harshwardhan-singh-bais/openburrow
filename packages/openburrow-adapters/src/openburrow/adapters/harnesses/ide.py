"""IDE agents (Cursor, Copilot Chat, Cline, Kilo, Windsurf, Antigravity...).

An IDE agent is never spawned by the daemon: the IDE starts the burrow MCP
server, and that server registers this lane on its own (``OPENBURROW_JOIN``)
as an attached lane, kept alive by its inbox polling. The "command" is the
MCP server itself, so the policy gate inspects exactly what runs.

Rejected: typing into the IDE's chat box. A sidebar webview has no input
stream to write to, and faking keystrokes into one breaks on every release.
The cost is that an IDE agent only sees room messages when it reads the room;
the daemon cannot wake it.
"""

from __future__ import annotations

import sys

from openburrow.adapters.harnesses.generic import GenericCliAdapter
from openburrow.adapters.room import CHAT_MCP_MODULE


class IdeAdapter(GenericCliAdapter):
    name = "ide"
    description = "An IDE's built-in agent, joined through the burrow MCP server."
    binary = sys.executable
    base_args: tuple[str, ...] = ("-m", CHAT_MCP_MODULE)
    mcp_native: bool = True
    # No prepare_room: the IDE's own config already points at the server, and
    # rewriting it with this lane's id would break the next session.


__all__ = ["IdeAdapter"]
