"""Stand-in for ``codex --json`` used by the Codex adapter contract test.

Reads prompts on stdin, one per line, and answers with the ``{"id", "msg": {...}}``
JSON envelope the adapter parses. A line starting with ``APPROVE`` produces a
frame that asks for approval, so the approval classification can be exercised
without a real Codex binary.

The envelope and event names are the *assumed* wire format documented in
``codex.py``; this stub pins the adapter to that contract so a change to either
side is a visible test failure rather than a silent mute.
"""

from __future__ import annotations

import json
import sys


def _emit(seq: int, inner: dict[str, object]) -> None:
    sys.stdout.write(json.dumps({"id": str(seq), "msg": inner}) + "\n")
    sys.stdout.flush()


def main() -> None:
    seq = 0
    for line in sys.stdin:
        prompt = line.strip()
        if not prompt:
            continue
        if prompt.startswith("APPROVE"):
            _emit(seq, {"type": "exec_command_begin", "command": "rm -rf build"})
            seq += 1
            _emit(seq, {"type": "error", "message": "requires approval to run command"})
            seq += 1
            continue
        _emit(seq, {"type": "agent_message", "message": f"echo: {prompt}"})
        seq += 1
        _emit(seq, {"type": "task_complete", "last_agent_message": f"done: {prompt}"})
        seq += 1


if __name__ == "__main__":
    main()
