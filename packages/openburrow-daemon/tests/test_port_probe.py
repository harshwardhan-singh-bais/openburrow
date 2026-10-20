"""Lane ports must skip ports another process holds (e.g. a second daemon)."""

from __future__ import annotations

import socket

from openburrow.daemon.sessions import _port_is_free


def test_a_bound_port_is_not_free() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as holder:
        holder.bind(("127.0.0.1", 0))
        holder.listen()
        port = holder.getsockname()[1]
        assert _port_is_free("127.0.0.1", port) is False
    assert _port_is_free("127.0.0.1", port) is True


def test_lane_port_allocation_is_unique_and_skips_a_busy_port() -> None:
    """Two harness servers on one machine must never be handed the same port.

    The daemon reserves a port per lane (OpenCode's ``serve`` needs a concrete
    number) before the spawn spec is built; the old hash-mod-100 derivation
    could hand two lanes the same one.
    """
    import socket
    from types import SimpleNamespace

    from openburrow.daemon.sessions import SessionManager

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as holder:
        holder.bind(("127.0.0.1", 0))
        holder.listen()
        busy = int(holder.getsockname()[1])

        manager = SessionManager.__new__(SessionManager)
        manager._running = {}
        manager._lane_ports = set()
        manager.config = SimpleNamespace(  # type: ignore[assignment]
            settings=SimpleNamespace(
                a2a_host="127.0.0.1",
                a2a_port_base=busy,
                a2a_port_range=5,
            )
        )
        first = manager._allocate_lane_port(busy)
        second = manager._allocate_lane_port(busy)
        third = manager._allocate_lane_port(busy)
        assert busy not in {first, second, third}
        assert len({first, second, third}) == 3
