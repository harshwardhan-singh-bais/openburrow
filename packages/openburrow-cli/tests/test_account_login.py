"""`burrow login`: the loopback callback only accepts the state it handed out."""

from __future__ import annotations

import contextlib
import threading
import urllib.error
import urllib.request
from typing import Any

import pytest

from openburrow.cli.commands import account


def _browser(callbacks: list[str]) -> Any:
    """Stand-in for the website: redirect back to the CLI with the given queries."""

    def open_page(_web: str, port: int, state: str) -> None:
        def go() -> None:
            for query in callbacks:
                url = f"http://127.0.0.1:{port}/cb?{query.format(state=state)}"
                with contextlib.suppress(urllib.error.HTTPError):
                    urllib.request.urlopen(url, timeout=5).read()

        threading.Thread(target=go, daemon=True).start()

    return open_page


def test_login_callback_rejects_wrong_state_then_accepts_right_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        account,
        "_open_login_page",
        _browser(
            ["state=forged&token=evil&relay=https://evil", "state={state}&token=t1&relay=https://r"]
        ),
    )
    got = account._wait_for_callback("https://web", "s" * 32)
    assert got["token"] == "t1"
    assert got["relay"] == "https://r"


def test_account_falls_back_to_owner_only_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    import keyring

    def broken(*_a: Any) -> None:
        raise RuntimeError("no keyring here")

    monkeypatch.setattr(account, "global_home", lambda: tmp_path)
    monkeypatch.setattr(keyring, "set_password", broken)
    monkeypatch.setattr(keyring, "get_password", broken)
    where = account._save_account({"relay": "https://r", "token": "t1"})
    assert "plaintext" in where
    assert account.load_account()["token"] == "t1"
    account._forget_account()
    assert account.load_account() == {}
