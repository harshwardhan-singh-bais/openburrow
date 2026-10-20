"""Shared harness for daemon-level end-to-end roadmap tests."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from openburrow.core.config.load import ResolvedConfig, load_config
from openburrow.core.config.settings import clear_settings_cache
from openburrow.daemon.ipc import IpcClient
from openburrow.daemon.server import Daemon

MINIMAL_CONFIG = """schema_version: 1
project:
  name: e2e
  default_branch: main
lanes: []
governance:
  require_delegation_authority: false
"""


@dataclass
class DaemonHarness:
    root: Path
    config: ResolvedConfig
    daemon: Daemon
    client: IpcClient

    async def call(self, method: str, **params: Any) -> Any:
        return await self.client.call(method, **params)

    @property
    def sessions(self) -> Any:
        """The started SessionManager; tests should not repeat the None check."""
        assert self.daemon.sessions is not None
        return self.daemon.sessions

    @property
    def database(self) -> Any:
        assert self.daemon.database is not None
        return self.daemon.database

    async def stop(self) -> None:
        await self.daemon.stop(reason="test")

    async def create_session(
        self, lanes: list[dict[str, Any]] | None = None, name: str = "e2e"
    ) -> dict[str, Any]:
        return await self.call("session.create", name=name, lanes=lanes or [])

    async def events(self, session_id: str, limit: int = 200) -> list[dict[str, Any]]:
        return await self.call("bus.tail", session=session_id, limit=limit)


async def wait_until(
    predicate: Callable[[], bool] | Callable[[], Awaitable[bool]],
    *,
    timeout: float = 5.0,
    interval: float = 0.05,
) -> bool:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        result = predicate()
        if asyncio.iscoroutine(result):
            result = await result
        if result:
            return True
        await asyncio.sleep(interval)
    return False


async def wait_for_event(
    harness: DaemonHarness,
    session_id: str,
    event_type: str,
    *,
    timeout: float = 5.0,
) -> dict[str, Any] | None:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        events = await harness.events(session_id, limit=500)
        for event in events:
            if event.get("event_type") == event_type:
                return event
        await asyncio.sleep(0.05)
    return None


def prepare_repo(tmp_path: Path, name: str = "repo", monkeypatch: Any = None, **env: Any) -> Path:
    root = tmp_path / name
    root.mkdir(parents=True, exist_ok=True)
    (root / "openburrow.yaml").write_text(MINIMAL_CONFIG, encoding="utf-8")
    if monkeypatch is not None:
        monkeypatch.setenv("OPENBURROW_ENV", "development")
        monkeypatch.setenv("OPENBURROW_LOG_LEVEL", "ERROR")
        monkeypatch.setenv("OPENBURROW_GLOBAL_HOME", str(tmp_path / "global"))
        monkeypatch.setenv("OPENBURROW_DAEMON_MULTI_REPO", "false")
        monkeypatch.setenv("OPENBURROW_NOTIFY_ENABLED", "false")
        monkeypatch.setenv("OPENBURROW_REEL_ENABLED", "false")
        for key, value in env.items():
            monkeypatch.setenv(f"OPENBURROW_{key.upper()}", str(value))
        clear_settings_cache()
    return root


async def start_harness(
    root: Path,
    *,
    monkeypatch: Any = None,
    **env: Any,
) -> DaemonHarness:
    if monkeypatch is not None:
        for key, value in env.items():
            monkeypatch.setenv(f"OPENBURROW_{key.upper()}", str(value))
        clear_settings_cache()
    config = load_config(root)
    daemon = Daemon(config)
    await daemon.start()
    return DaemonHarness(
        root=root,
        config=config,
        daemon=daemon,
        client=IpcClient(config.paths),
    )
