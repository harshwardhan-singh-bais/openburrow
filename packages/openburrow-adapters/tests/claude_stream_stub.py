"""Stand-in for ``claude -p --input-format stream-json --output-format stream-json``.

Mirrors the real CLI's contract as measured against Claude Code 2.1.353:

* On Windows, exits 1 with Bun's message if ``SystemRoot`` is unset — the
  exact failure that crashed every Claude lane.
* Reads one JSON ``user`` message per line; a non-JSON line is an error (exit 1).
* Answers each with an ``assistant`` frame and a ``result`` frame, and stays up
  for the next turn. Exits 0 when stdin closes.
"""

from __future__ import annotations

import json
import os
import sys


def emit(frame: dict[str, object]) -> None:
    sys.stdout.write(json.dumps(frame) + "\n")
    sys.stdout.flush()


def main() -> int:
    if sys.platform.startswith("win") and not os.environ.get("SYSTEMROOT"):
        sys.stderr.write(
            "error: The %SystemRoot% environment variable is not set. "
            "Bun needs this set in order for network requests to work.\n"
        )
        return 1
    emit({"type": "system", "subtype": "init", "argv": sys.argv[1:]})
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            message = json.loads(line)
            text = message["message"]["content"]
        except (ValueError, KeyError, TypeError):
            sys.stderr.write(f"error: expected a stream-json user message, got {line!r}\n")
            return 1
        reply = f"echo: {text}"
        emit({"type": "assistant", "message": {"content": [{"type": "text", "text": reply}]}})
        emit({"type": "result", "subtype": "success", "result": reply, "is_error": False})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
