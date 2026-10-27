"""Stand-in for ``opencode serve`` used by the OpenCode adapter contract tests.

Mirrors the HTTP contract the adapter relies on:

* ``GET /app`` — health probe used by ``_await_server``.
* ``POST /session`` — creates a session and returns its id.
* ``POST /session/{id}/message`` — accepts a prompt.
* ``GET /session/{id}/message`` — lists messages. The first poll after a prompt
  returns the assistant message with an **empty** ``parts`` list and a later
  poll fills the same message id, which is the exact shape that made the old
  poller mark the message seen and never reply.
"""

from __future__ import annotations

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

_PROMPTS: list[str] = []
_POLLS = {"count": 0}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args: Any) -> None:
        return

    def _json(self, payload: Any, status: int = 200) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/app":
            self._json({})
            return
        if self.path.startswith("/session/") and self.path.endswith("/message"):
            count = _POLLS["count"]
            _POLLS["count"] = count + 1
            if not _PROMPTS:
                self._json([])
            elif count == 0:
                self._json([{"info": {"id": "msg_1", "role": "assistant"}, "parts": []}])
            else:
                self._json(
                    [
                        {
                            "info": {"id": "msg_1", "role": "assistant", "completed": True},
                            "parts": [{"type": "text", "text": f"echo: {_PROMPTS[-1]}"}],
                        }
                    ]
                )
            return
        self._json({}, 404)

    def do_POST(self) -> None:
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        payload = json.loads(raw or b"{}")
        if self.path == "/session":
            self._json({"id": "ses_stub"})
            return
        if self.path.endswith("/message"):
            text = ""
            for part in payload.get("parts") or []:
                if isinstance(part, dict) and part.get("type") == "text":
                    text += str(part.get("text") or "")
            _PROMPTS.append(text)
            _POLLS["count"] = 0
            self._json({"id": "msg_1"})
            return
        self._json({}, 404)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", nargs="?", default="serve")
    parser.add_argument("--port", type=int, default=4096)
    parser.add_argument("--hostname", default="127.0.0.1")
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.hostname or "127.0.0.1", args.port), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()
