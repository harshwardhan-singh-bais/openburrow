"""OpenHands adapter (roadmap item 21).

OpenHands is an autonomous coding agent whose CLI runs as an interactive
session. Its output is textual, so this adapter uses the conservative fallback
profile: long-lived PTY session, parsed output, no structured mode claimed.
Keeping it at the honest floor means the capability-mismatch detector cannot
fire on honest behaviour, and a future structured CLI can raise the flags when
it is actually verified.
"""

from __future__ import annotations

from openburrow.a2a.card import SkillSpec
from openburrow.adapters.harnesses.generic import GenericCliAdapter
from openburrow.core.models import Lane


class OpenHandsAdapter(GenericCliAdapter):
    name = "openhands"
    description = "OpenHands — autonomous coding agent CLI; output parsed, not typed."
    binary = "openhands"
    binary_env = "OPENHANDS_BIN"
    docs_url = "https://docs.all-hands.dev/"

    base_args: tuple[str, ...] = ()
    structured_args: tuple[str, ...] = ()
    has_structured_mode: bool = False
    is_resumable: bool = False
    mcp_native: bool = True

    def skills(self) -> list[SkillSpec]:
        return [
            SkillSpec(
                skill_id="openhands-implement",
                name="Implement a change",
                description="Carry out a coding task in the lane worktree and report the result.",
                tags=["code", "mcp-native"],
            )
        ]

    credential_env: tuple[str, ...] = (
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "OPENHANDS_API_KEY",
    )

    def extra_env(self, lane: Lane) -> dict[str, str]:
        import os

        env = super().extra_env(lane)
        for key in ("OPENHANDS_MODEL", "LLM_MODEL"):
            value = os.environ.get(key)
            if value:
                env[key] = value
        return env


__all__ = ["OpenHandsAdapter"]
