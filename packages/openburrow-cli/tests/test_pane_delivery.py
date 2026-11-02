"""`burrow open` types a room message, then presses Enter as its own keystroke."""

from __future__ import annotations

from typing import Any

import pytest

from openburrow.cli.commands import pane


class _Client:
    def __init__(self) -> None:
        self.replies: list[dict[str, Any]] = [{"messages": ["[alice] hi"]}, {"closed": True}]

    async def call(self, method: str, **_: Any) -> dict[str, Any]:
        assert method == "lane.inbox"
        return self.replies.pop(0)


def test_enter_is_typed_separately(monkeypatch: pytest.MonkeyPatch) -> None:
    # Typed in one burst, a TUI treats the Enter as part of a paste and never sends.
    monkeypatch.setattr(pane.time, "sleep", lambda _s: None)
    typed: list[str] = []
    pane._deliver_loop(_Client(), "lane_x", lambda: True, typed.append)
    assert typed == [pane.as_typed_line("[alice] hi"), "\r"]


def test_wt_layout_is_one_command_with_a_pane_per_agent() -> None:
    [argv] = pane.layout_commands(
        "wt", ["burrow"], "C:/r", "sess_ABCDEF", ["claude-code", "opencode"], []
    )
    assert argv[:3] == ["wt", "-w", "new"]
    assert argv.count(";") == 2
    assert argv[8:12] == ["burrow", "tui", "--session", "sess_ABCDEF"]
    assert argv[argv.index(";") + 1 : argv.index(";") + 3] == ["split-pane", "-V"]
    assert "opencode" in argv and "claude-code" in argv


def test_tmux_layout_tiles_and_attaches() -> None:
    steps = pane.layout_commands("tmux", ["burrow"], "/r", "sess_abcdef", ["codex"], ["--worktree"])
    assert steps[0][:3] == ["tmux", "new-session", "-d"]
    assert steps[1][-1] == "burrow open codex --worktree"
    assert steps[-1] == ["tmux", "attach-session", "-t", "burrow-abcdef"]
