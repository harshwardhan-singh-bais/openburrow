"""Claude Code adapter.

Claude Code is driven in its long-lived streaming mode over plain pipes:
``claude -p --input-format stream-json --output-format stream-json --verbose``.
Each prompt is one JSON ``user`` message on stdin; each turn ends with one
``result`` frame on stdout; the process stays up between turns. It keeps its
own credentials in ``~/.claude`` — the adapter never touches them, it only
passes through the environment variable names the lane template declared.

Notable behaviour: Claude Code is the harness most likely to be the one making
a *review* decision in a negotiation, because it is strong at reasoning about a
diff. The adapter therefore advertises the review skill prominently.

The ``stream-json`` schema is Anthropic's message envelope wrapped in a small
event frame, which is why this adapter overrides the mapper rather than
inheriting it: the base can extract the text and the usage, but only this
adapter knows that ``"assistant"`` means "the lane is talking" and that
``"result"`` is the frame that ends the run.
"""

from __future__ import annotations

import json
import os
from typing import Any

from openburrow.a2a.card import SkillSpec
from openburrow.adapters.base import HarnessOutput, SpawnSpec
from openburrow.adapters.harnesses.generic import _DIFF_HEADER, GenericCliAdapter
from openburrow.core.models import Lane

#: Every tool of the room's chat MCP server (Claude Code's server-wide rule).
CHAT_TOOLS = "mcp__burrow"


class ClaudeCodeAdapter(GenericCliAdapter):
    name = "claude-code"
    description = "Claude Code — Anthropic's terminal agent, PTY-driven with a stream-json mode."
    binary = "claude"
    binary_env = "CLAUDE_CODE_BIN"
    docs_url = "https://docs.anthropic.com/en/docs/claude-code"

    base_args: tuple[str, ...] = ()
    #: ``--verbose`` is not decoration, and it is not optional.
    #:
    #: ``--output-format stream-json`` puts the CLI into print mode, and Claude
    #: Code 2.1.265 refuses that combination without it — measured against the
    #: real binary, by running this adapter's own argv with a prompt on stdin:
    #:
    #:     Error: When using --print, --output-format=stream-json requires --verbose
    #:
    #: Without the flag the lane started, printed that one line, and emitted no
    #: frames at all. The adapter would have seen a silent harness and published
    #: nothing — the exact failure its :meth:`_from_json` override exists to
    #: prevent, arriving by a route the override cannot see. This is why the
    #: adapter is verified against the installed binary and not only against a
    #: frame fixture: every fixture agreed with the declaration.
    #:
    #: ``-p --input-format stream-json`` is what makes the lane *long-lived*.
    #: The previous argv (output flags only, run in a PTY) did not enter print
    #: mode at all: Claude Code opened its interactive TUI, the prompt typed into
    #: it was never answered, and no stream-json frame was ever emitted. Measured
    #: against Claude Code 2.1.353: this argv answers turn after turn in one
    #: process and exits 0 when stdin closes.
    structured_args: tuple[str, ...] = (
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
    )
    #: Print mode cannot stop to ask before a tool runs, so it needs a mode up
    #: front. ``acceptEdits`` lets the lane edit files in its own worktree and
    #: nothing more (shell commands are still refused). Widen it per lane in
    #: openburrow.yaml with ``extra_args: ["--permission-mode", "<mode>"]`` or
    #: ``--allowedTools``; we never default to skipping permissions.
    default_permission_mode: str = "acceptEdits"
    #: Shell commands a lane may run without asking: test runners only, so an
    #: implementer can verify its own work ("create tests and run them") without
    #: a general shell. Prefix rules, so ``pytest -q tests/`` matches. Replaced
    #: wholesale by a template's own ``--allowedTools``.
    default_allowed_tools: tuple[str, ...] = (
        "Bash(pytest:*)",
        "Bash(python -m pytest:*)",
        "Bash(py -m pytest:*)",
        "Bash(uv run pytest:*)",
        "Bash(python -m unittest:*)",
        "Bash(npm test:*)",
        "Bash(npm run test:*)",
        "Bash(cargo test:*)",
        "Bash(go test:*)",
    )
    prompt_as_arg: bool = True
    prompt_flag: str = "-p"
    has_structured_mode: bool = True
    is_resumable: bool = True
    mcp_native: bool = True

    #: Frame types that close a run. Claude Code emits exactly one.
    TERMINAL_FRAMES: frozenset[str] = frozenset({"result"})

    def skills(self) -> list[SkillSpec]:
        return [
            SkillSpec(
                skill_id="claude-review",
                name="Deep diff review",
                description="Reason carefully about a proposed diff and respond with a performative.",
                tags=["review", "reasoning"],
                examples=["Would this signature change break callers?", "Is this migration safe?"],
            )
        ]

    #: Credentials this harness understands. A lane gets one only by granting it
    #: in its template's ``env_passthrough``.
    credential_env: tuple[str, ...] = ("ANTHROPIC_API_KEY",)

    def extra_env(self, lane: Lane) -> dict[str, str]:
        """Pass through only the credential names this lane was granted.

        This docstring said exactly that before it was true, and it was false:
        ``ANTHROPIC_API_KEY`` was copied from the ambient environment whether or
        not the lane's template mentioned it. "Included by default because Claude
        Code is useless without it" is a real concern and it is now handled where
        it belongs — in the template, which grants the key explicitly, and in
        ``burrow init``, which writes that grant.

        ``ANTHROPIC_MODEL`` and ``CLAUDE_CODE_USE_BEDROCK`` are configuration
        rather than secrets, so they are read from the ambient environment and
        are not subject to the grant. They still come after ``super()``, because
        that is where the granted credentials are.
        """
        env = super().extra_env(lane)
        for key in ("ANTHROPIC_MODEL", "CLAUDE_CODE_USE_BEDROCK"):
            value = os.environ.get(key)
            if value:
                env[key] = value
        return env

    # --- spawn & prompt --------------------------------------------------
    def _streaming(self) -> bool:
        return self.settings.adapter_structured_output != "never"

    def build_spawn_spec(self, lane: Lane) -> SpawnSpec:
        """Pipes, not a PTY, in streaming mode: the transport is JSON lines.

        Still pure (rule 5): it only rewrites the spec the base built.
        """
        spec = super().build_spawn_spec(lane)
        if lane.metadata.get("attached"):
            # Interactive TUI in the user's pane: it asks its human for
            # permissions as usual, so only the room's own tools are pre-allowed.
            spec.command.extend([*self._room_args(lane), "--allowedTools", CHAT_TOOLS])
            return spec
        if not self._streaming():
            return spec
        spec.use_pty = False
        extra = [str(arg) for arg in lane.metadata.get("extra_args") or []]
        chose_mode = any(
            arg in ("--permission-mode", "--dangerously-skip-permissions")
            or arg.startswith("--permission-mode=")
            for arg in extra
        )
        chose_tools = any(
            arg.split("=", 1)[0] in ("--allowedTools", "--allowed-tools") for arg in extra
        )
        spec.command.extend(self._room_args(lane))
        # The room's chat tools are always allowed: talking is the point of a
        # lane, and they can do nothing but post, read and list. A template's
        # own --allowedTools gets them added to its list rather than a second
        # flag, whose merge behaviour we would only be guessing at.
        if chose_tools:
            for i, arg in enumerate(spec.command):
                name = arg.split("=", 1)[0]
                if name in ("--allowedTools", "--allowed-tools"):
                    if "=" in arg:
                        spec.command[i] = f"{arg},{CHAT_TOOLS}"
                    else:
                        spec.command.insert(i + 1, CHAT_TOOLS)
                    break
        else:
            spec.command.extend(["--allowedTools", *self.default_allowed_tools, CHAT_TOOLS])
        # Last, so it also ends --allowedTools' variadic list.
        if not chose_mode:
            spec.command.extend(["--permission-mode", self.default_permission_mode])
        return spec

    def _room_args(self, lane: Lane) -> list[str]:
        """Join the room: the chat MCP server, and the room's house rules.

        Passed inline (JSON on the command line), so building the spec still
        writes nothing (AGENTS.md rule 5).
        """
        import sys

        from openburrow.adapters.room import CHAT_MCP_MODULE, ROOM_INSTRUCTIONS

        config = {
            "mcpServers": {
                "burrow": {
                    "command": sys.executable,
                    "args": ["-m", CHAT_MCP_MODULE],
                    "env": {
                        "OPENBURROW_LANE_ID": lane.id,
                        "OPENBURROW_SESSION_ID": lane.session_id,
                        "OPENBURROW_REPO_ROOT": str(lane.metadata.get("repo_root") or ""),
                    },
                }
            }
        }
        return [
            "--mcp-config",
            json.dumps(config),
            "--append-system-prompt",
            f"Your name in this room is {lane.name}. {ROOM_INSTRUCTIONS}",
        ]

    async def send_prompt(self, lane: Lane, prompt: str) -> None:
        """One stream-json ``user`` message per prompt.

        A bare text line is not a message in ``--input-format stream-json``;
        Claude Code rejects it and exits, so plain text must never reach stdin.
        """
        if not self._streaming() or self._pty is not None:
            await super().send_prompt(lane, prompt)
            return
        self._pending_prompt = prompt
        if self.process is None or self.process.stdin is None:
            raise RuntimeError(f"{self.name} is not running")
        message = {"type": "user", "message": {"role": "user", "content": prompt}}
        self.process.stdin.write((json.dumps(message) + "\n").encode("utf-8"))
        await self.process.stdin.drain()

    # --- frame mapping -----------------------------------------------------
    def _from_json(self, payload: dict[str, Any]) -> HarnessOutput:
        """Map one ``stream-json`` frame onto a bus-visible output.

        The base mapper extracts text and usage correctly — including from
        Claude Code's nested ``message`` envelope — but it cannot classify,
        because ``kind`` is the harness's own vocabulary. Claude Code calls its
        main frame ``"assistant"``, and
        :meth:`~openburrow.adapters.base.HarnessAdapter.translate_output`
        broadcasts only ``plan|diff|result|error|status``. Left to the base,
        every frame carried kind ``"assistant"`` or ``"system"`` and was
        therefore **never broadcast**. The lane was talking and the bus heard
        nothing: no error, no warning, just silence, which is the hardest kind
        of failure to notice and the reason this override exists.

        =============  =====================================================
        ``system``     ``status`` — the init frame; its ``session_id`` is
                       captured so ``is_resumable`` has something to resume
        ``assistant``  ``tool-call`` when the content is a tool invocation,
                       ``diff`` when the prose carries one, otherwise
                       ``result`` (non-terminal) so the reply reaches the bus
        ``user``       ``status`` — tool results being fed back in
        ``result``     ``error`` when ``is_error``, else ``result``; terminal
                       either way, because this frame ends the run
        =============  =====================================================

        ``total_cost_usd`` is deliberately **not** passed to
        :meth:`~openburrow.core.models.session.Lane.record_usage`. That field is
        cumulative for the session while ``record_usage`` accumulates, so
        feeding it in would report the running total as the cost of every turn
        and inflate the figure quadratically. It stays in ``data``, where a
        consumer that knows the semantics can read it without the model layer
        silently mis-adding it.
        """
        output = super()._from_json(payload)
        frame = str(payload.get("type") or "")

        if frame == "system":
            session_id = payload.get("session_id")
            if session_id and self.lane is not None:
                self.lane.metadata.setdefault("harness_session_id", str(session_id))
            output.kind = "status"
            output.data = {**output.data, "openburrow:frame": "init"}

        elif frame == "assistant":
            kind, extra = self._classify_assistant(payload, output)
            output.kind = kind
            output.data = {**output.data, **extra}

        elif frame == "user":
            output.kind = "status"
            output.data = {**output.data, "openburrow:frame": "tool-result"}

        elif frame in self.TERMINAL_FRAMES:
            output.kind = "error" if payload.get("is_error") else "result"
            output.terminal = True

        return output

    @staticmethod
    def _classify_assistant(
        payload: dict[str, Any], output: HarnessOutput
    ) -> tuple[str, dict[str, Any]]:
        """Decide what an ``assistant`` frame is: tool call, diff, or reply.

        A frame can carry prose and tool invocations at once, so the order is
        deliberate. A tool invocation is the more specific fact: a frame reading
        ``"Let me read that file."`` alongside a ``Read`` block is better
        described as a tool call than as a reply.

        Fills in ``output.text`` for a pure tool call. A ``tool_use`` block
        carries no prose of its own, so such a frame would otherwise reach the
        buffer with empty text and the tool name — the only information it had —
        would be lost.
        """
        message = payload.get("message")
        blocks = message.get("content") if isinstance(message, dict) else None

        tool_names: list[str] = []
        if isinstance(blocks, list):
            tool_names = [
                str(block.get("name") or "tool")
                for block in blocks
                if isinstance(block, dict) and block.get("type") == "tool_use"
            ]

        if tool_names:
            if not output.text.strip():
                output.text = "tool_use: " + ", ".join(tool_names)
            return "tool-call", {"openburrow:tools": tool_names}

        if output.artifacts or _DIFF_HEADER.search(output.text):
            return "diff", {}

        return "result", {}


__all__ = ["ClaudeCodeAdapter"]
