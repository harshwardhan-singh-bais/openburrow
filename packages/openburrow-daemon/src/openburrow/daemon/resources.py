"""Daemon self resource caps (roadmap item 66).

The daemon is allowed to saturate the machine while running agents, which is a
real problem when it shares a laptop or a CI runner. The settings
``daemon_max_cpu_pct`` and ``daemon_max_mem_mb`` existed as inert config; this
module turns them into an actual monitor and an actual admission brake.

Tradeoff: the daemon does not ``SIGKILL`` itself or hard-limit address space.
Doing so would kill in-flight sessions without warning and Windows has no
reliable ``setrlimit`` equivalent. Instead, pressure flips admission closed
(new lane starts are refused with a clear error), lowers process priority where
the platform allows it, and emits a bus event so the operator sees why.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from openburrow.core.logging import get_logger

log = get_logger(__name__)


@dataclass(slots=True)
class ResourceReading:
    cpu_pct: float
    mem_mb: float
    over_cpu: bool
    over_mem: bool

    @property
    def pressure(self) -> bool:
        return self.over_cpu or self.over_mem

    def as_dict(self) -> dict[str, Any]:
        return {
            "cpu_pct": round(self.cpu_pct, 2),
            "mem_mb": round(self.mem_mb, 2),
            "over_cpu": self.over_cpu,
            "over_mem": self.over_mem,
            "pressure": self.pressure,
        }


Meter = Callable[[], tuple[float, float]]


def _default_meter() -> tuple[float, float]:
    """Current process CPU percentage and RSS in MB. ``(0, 0)`` if unreadable."""
    try:
        import psutil  # type: ignore[import-untyped]

        process = psutil.Process(os.getpid())
        return float(process.cpu_percent(interval=None)), float(
            process.memory_info().rss / (1024 * 1024)
        )
    except Exception as exc:  # psutil unavailable or platform denied
        log.debug("resources.meter_unavailable", error=str(exc))
        return 0.0, 0.0


class ResourceGovernor:
    """Samples the daemon's own CPU/memory and decides when to brake."""

    def __init__(
        self,
        settings: Any,
        *,
        meter: Meter | None = None,
        process: Any | None = None,
    ) -> None:
        self.settings = settings
        self.max_cpu_pct = float(getattr(settings, "daemon_max_cpu_pct", 0) or 0)
        self.max_mem_mb = float(getattr(settings, "daemon_max_mem_mb", 0) or 0)
        self._meter = meter or _default_meter
        self._process = process
        self.paused = False
        self.last_reading: ResourceReading | None = None
        self.pressure_samples = 0
        self._lowered_priority = False

    @property
    def enabled(self) -> bool:
        return self.max_cpu_pct > 0 or self.max_mem_mb > 0

    def read(self) -> ResourceReading:
        cpu, mem = self._meter()
        over_cpu = self.max_cpu_pct > 0 and cpu > self.max_cpu_pct
        over_mem = self.max_mem_mb > 0 and mem > self.max_mem_mb
        reading = ResourceReading(
            cpu_pct=float(cpu),
            mem_mb=float(mem),
            over_cpu=over_cpu,
            over_mem=over_mem,
        )
        self.last_reading = reading
        if reading.pressure:
            self.pressure_samples += 1
        return reading

    def _apply_priority(self) -> None:
        """Best-effort lower priority under pressure (no hard failure)."""
        if self._lowered_priority:
            return
        self._lowered_priority = True
        try:
            if self._process is not None:
                self._process.nice(10)
                return
            import psutil

            proc = psutil.Process(os.getpid())
            proc.nice(10)
        except Exception as exc:
            log.debug("resources.priority_unavailable", error=str(exc))

    def evaluate(self) -> tuple[ResourceReading, bool]:
        """One check. Returns (reading, changed) where ``changed`` is pause state."""
        reading = self.read()
        should_pause = reading.pressure
        changed = should_pause != self.paused
        self.paused = should_pause
        if should_pause:
            self._apply_priority()
        return reading, changed

    def status(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "max_cpu_pct": self.max_cpu_pct,
            "max_mem_mb": self.max_mem_mb,
            "paused": self.paused,
            "pressure_samples": self.pressure_samples,
            "last": self.last_reading.as_dict() if self.last_reading else None,
        }


__all__ = ["Meter", "ResourceGovernor", "ResourceReading"]
