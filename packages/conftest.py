"""Repository-wide pytest hooks.

One hook, for the ``e2e`` marker. ``pyproject.toml`` declares that marker as
"spawns real harnesses (skipped unless ``OPENBURROW_E2E=1``)", ``.env.example``
documents ``OPENBURROW_E2E``, and ``Settings.e2e`` carries it — but until this
file existed nothing implemented the skip and no test carried the marker, so the
documented behaviour was a comment in three places and a mechanism in none. That
is the declared-and-inert shape this repository keeps finding, and the cost of it
here is concrete rather than theoretical: a test that spawns Claude Code on
somebody's laptop, in CI, without anyone having asked for it.

The skip lives in a hook rather than in a ``@pytest.mark.skipif`` on each test so
that *forgetting* the decorator is impossible. A marker is checked for every
collected item; a decorator is only checked where somebody remembered to write
one, and the failure mode of forgetting is a real harness running by accident.
"""

from __future__ import annotations

import contextlib
import os

import pytest


def real_harnesses_enabled() -> bool:
    """Whether tests may spawn the harness binaries installed on this machine.

    Reads ``Settings.e2e`` rather than ``os.environ`` directly, for two reasons.
    It makes the documented switch work from a ``.env`` file as well as from the
    shell, which is how every other setting in this project behaves; and it gives
    the declared field the consumer that makes it real, which is what the rule
    "grep for a setting's consumers before believing it works" asks for.

    Falls back to the raw variable if settings cannot load. A malformed ``.env``
    turning into "the whole suite fails to collect" would be a far worse outcome
    than reading one flag the wrong way — and the fallback is still off unless
    the variable is explicitly set, so the failure direction is safe.
    """
    try:
        from openburrow.core.config.settings import get_settings

        return bool(get_settings().e2e)
    except Exception:
        return os.environ.get("OPENBURROW_E2E", "0") not in ("", "0")


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Skip every ``e2e`` item unless real harnesses were explicitly requested.

    Takes only ``items`` from the hook's signature. Pluggy passes a subset of the
    declared arguments, so dropping ``config`` is allowed and cheaper than taking
    it and suppressing the unused-argument warning it would earn.
    """
    if real_harnesses_enabled():
        return
    skip = pytest.mark.skip(reason="e2e: spawns a real harness — set OPENBURROW_E2E=1 to run")
    for item in items:
        if "e2e" in item.keywords:
            item.add_marker(skip)


_DOTENV_INJECTED: dict[str, str] = {}


def _strip_repo_dotenv_values() -> None:
    """Remove env vars that a dependency loaded from the repo's ``.env``.

    ``litellm`` calls ``load_dotenv()`` on import (through the planner tests),
    so the developer's ``.env`` can reappear in ``os.environ`` mid-suite even
    after the session fixture disabled pydantic's own ``env_file`` loading.
    Only values identical to the file's value are removed; a value a caller
    actually supplied (``OPENBURROW_E2E=1``, a real ``OPENBURROW_TEST_DB_URL``)
    differs and is kept.
    """
    import os

    for key, value in _DOTENV_INJECTED.items():
        if value is not None and os.environ.get(key) == value:
            os.environ.pop(key, None)


@pytest.fixture(scope="session", autouse=True)
def _isolate_tests_from_repo_dotenv():
    """Make tests independent of a developer's ``.env`` in the repository root.

    Both layers leak when a developer copies ``.env.example`` to ``.env``:
    pydantic loads it from the cwd for every ``Settings``, and any dependency
    importing ``python-dotenv`` (litellm does) injects its keys into the test
    process environment. The example policy is deny-by-default with an
    allowlist that does not name ``python.exe``, so every mock harness spawn
    was refused; its placeholder ``OPENBURROW_TEST_DB_URL=sqlite...`` also sent
    the Postgres tests a SQLite URL. Values explicitly supplied by a caller do
    not equal the file's value and are kept; test-local ``monkeypatch.setenv``
    still wins because it runs after the per-test strip below.
    """
    from pathlib import Path

    from openburrow.core.config.settings import Settings, clear_settings_cache

    _DOTENV_INJECTED.clear()
    dotenv_path = Path(__file__).resolve().parents[1] / ".env"
    if dotenv_path.is_file():
        with contextlib.suppress(Exception):
            from dotenv import dotenv_values

            for key, value in dotenv_values(dotenv_path).items():
                if value is not None:
                    _DOTENV_INJECTED[key] = value
    _strip_repo_dotenv_values()
    original = Settings.model_config.get("env_file")
    Settings.model_config["env_file"] = ()
    clear_settings_cache()
    yield
    Settings.model_config["env_file"] = original
    clear_settings_cache()


@pytest.fixture(autouse=True)
def _strip_dotenv_before_each_test():
    """Undo ``load_dotenv()`` side effects between tests, keeping callers' env."""
    _strip_repo_dotenv_values()
    yield
