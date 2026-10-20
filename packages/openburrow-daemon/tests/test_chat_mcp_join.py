"""An IDE-started chat MCP server attaches its own lane to the open room."""

from __future__ import annotations

from typing import Any

import pytest

from openburrow.daemon import chat_mcp


class _FakeClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def call(self, method: str, **params: Any) -> Any:
        self.calls.append((method, params))
        if method == "session.list":
            return [{"id": "sess_room"}]
        if method == "session.show":
            return {"running_lanes": [{"name": "cursor"}]}
        if method == "lane.attach":
            return {"lane": {"id": "lane_new"}}
        raise AssertionError(method)


async def test_join_attaches_an_ide_lane_under_a_free_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = _FakeClient()
    monkeypatch.setattr(chat_mcp, "_client", lambda: fake)
    monkeypatch.delenv("OPENBURROW_LANE_ID", raising=False)
    monkeypatch.delenv("OPENBURROW_SESSION_ID", raising=False)

    await chat_mcp._join("cursor")

    method, params = fake.calls[-1]
    assert method == "lane.attach"
    assert params["harness"] == "ide"
    assert params["name"] == "cursor-2"  # "cursor" is already in the room
    assert chat_mcp._ids() == ("sess_room", "lane_new")
