"""Amp CLI (``amp``) adapter.

Joins the room with ``--mcp-config`` as inline JSON. Rejected: the workspace
file ``.amp/settings.json``, whose servers wait for a manual approval that a
lane started by the daemon would sit behind forever.
"""

from __future__ import annotations

import json

from openburrow.adapters.base import SpawnSpec
from openburrow.adapters.harnesses.generic import GenericCliAdapter
from openburrow.core.models import Lane


class AmpAdapter(GenericCliAdapter):
    name = "amp"
    description = "Amp CLI by Sourcegraph, MCP-native."
    binary = "amp"
    binary_env = "AMP_BIN"
    docs_url = "https://ampcode.com/manual"
    mcp_native: bool = True
    credential_env: tuple[str, ...] = ("AMP_API_KEY",)

    def build_spawn_spec(self, lane: Lane) -> SpawnSpec:
        from openburrow.adapters.room import mcp_server_spec

        spec = super().build_spawn_spec(lane)
        spec.command.extend(["--mcp-config", json.dumps({"burrow": mcp_server_spec(lane)})])
        return spec


__all__ = ["AmpAdapter"]
