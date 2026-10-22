"""A lane A2A server whose port is taken must fail, not kill the process.

uvicorn answers a failed bind with ``sys.exit(3)``. Run inside a task, that
SystemExit escaped the event loop and took the whole daemon down. And the
readiness probe hit ``/health`` on whatever else held the port, so the lane
could publish an endpoint that belonged to another process.
"""

from __future__ import annotations

import socket

import pytest

from openburrow.a2a import LaneA2AServer
from openburrow.core.models import Lane, LaneRole


async def _noop(*_args: object) -> None:
    return None


def make_server(port: int) -> LaneA2AServer:
    lane = Lane(
        name="bind-probe", harness="mock", session_id="sess_bind", role=LaneRole.IMPLEMENTER
    )
    return LaneA2AServer(lane, on_message=_noop, fetch_task=_noop, cancel_task=_noop, port=port)


async def test_taken_port_raises_oserror_instead_of_exiting() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as holder:
        holder.bind(("127.0.0.1", 0))
        holder.listen()
        port = holder.getsockname()[1]
        server = make_server(port)
        with pytest.raises(OSError):
            await server.start()
        assert server.lane.a2a_endpoint == "", "must not publish another process's port"
