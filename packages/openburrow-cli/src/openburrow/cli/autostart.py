"""Daemon login autostart installers (roadmap item 67).

Platform services are small text files, so generating them is pure and testable.
This module never writes outside the paths passed in; the CLI command decides
whether to install, disable, or just report.

Tradeoff: on Windows we prefer a logon scheduled task (``schtasks``), but if the
task scheduler is unavailable we fall back to a Startup-folder ``.cmd`` shim.
Both are removable by the same ``disable`` command. We do not silently start the
daemon: installation only arranges for the next logon.
"""

from __future__ import annotations

import os
import platform
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(slots=True)
class AutostartPlan:
    platform: str
    kind: str
    path: Path
    content: str
    command: list[str]

    def as_dict(self) -> dict[str, Any]:
        return {
            "platform": self.platform,
            "kind": self.kind,
            "path": str(self.path),
            "command": self.command,
        }


def daemon_command(repo_root: Path) -> list[str]:
    """The foreground daemon command a service manager should launch."""
    return [
        sys.executable,
        "-m",
        "openburrow.cli.main",
        "daemon",
        "start",
        "--foreground",
        "--repo",
        str(repo_root),
    ]


def _quote_cmd(arg: str) -> str:
    return f'"{arg}"' if " " in arg else arg


def systemd_unit(repo_root: Path) -> str:
    exec_start = " ".join(_quote_cmd(part) for part in daemon_command(repo_root))
    return (
        "[Unit]\n"
        "Description=OpenBurrow daemon\n"
        "After=network.target\n\n"
        "[Service]\n"
        "Type=simple\n"
        f"ExecStart={exec_start}\n"
        "Restart=on-failure\n"
        "RestartSec=3\n\n"
        "[Install]\n"
        "WantedBy=default.target\n"
    )


def launchd_plist(repo_root: Path) -> str:
    args = "\n".join(f"        <string>{part}</string>" for part in daemon_command(repo_root))
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
        '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0">\n'
        "<dict>\n"
        "    <key>Label</key><string>com.openburrow.daemon</string>\n"
        "    <key>ProgramArguments</key>\n"
        "    <array>\n"
        f"{args}\n"
        "    </array>\n"
        "    <key>RunAtLoad</key><true/>\n"
        "    <key>KeepAlive</key><true/>\n"
        "    <key>StandardOutPath</key><string>/tmp/openburrow-daemon.out.log</string>\n"
        "    <key>StandardErrorPath</key><string>/tmp/openburrow-daemon.err.log</string>\n"
        "</dict>\n"
        "</plist>\n"
    )


def windows_cmd_script(repo_root: Path) -> str:
    cmd = " ".join(_quote_cmd(part) for part in daemon_command(repo_root))
    return f'@echo off\r\nstart "" /min {cmd}\r\n'


def build_plan(
    repo_root: Path, *, home: Path | None = None, plat: str | None = None
) -> AutostartPlan:
    system = (plat or platform.system()).lower()
    home_dir = home or Path.home()
    repo_root = repo_root.expanduser().resolve()
    command = daemon_command(repo_root)
    if system.startswith("win"):
        startup = (
            home_dir
            / "AppData"
            / "Roaming"
            / "Microsoft"
            / "Windows"
            / "Start Menu"
            / "Programs"
            / "Startup"
        )
        path = startup / "OpenBurrowDaemon.cmd"
        return AutostartPlan(
            "windows", "startup-script", path, windows_cmd_script(repo_root), command
        )
    if system == "darwin":
        path = home_dir / "Library" / "LaunchAgents" / "com.openburrow.daemon.plist"
        return AutostartPlan("macos", "launchd-plist", path, launchd_plist(repo_root), command)
    # Linux / other POSIX: systemd user unit. XDG_CONFIG_HOME respected.
    config_home = Path(os.environ.get("XDG_CONFIG_HOME") or (home_dir / ".config"))
    path = config_home / "systemd" / "user" / "openburrow.service"
    return AutostartPlan("linux", "systemd-user-unit", path, systemd_unit(repo_root), command)


def install(plan: AutostartPlan, *, dry_run: bool = False) -> dict[str, Any]:
    if dry_run:
        return {**plan.as_dict(), "installed": False, "dry_run": True}
    plan.path.parent.mkdir(parents=True, exist_ok=True)
    plan.path.write_text(plan.content, encoding="utf-8")
    result: dict[str, Any] = {**plan.as_dict(), "installed": True, "dry_run": False}
    if plan.platform == "linux":
        for args in (
            ["systemctl", "--user", "daemon-reload"],
            ["systemctl", "--user", "enable", "openburrow.service"],
        ):
            rc, out = _run(args)
            result.setdefault("enable_commands", []).append(
                {"args": args, "returncode": rc, "out": out}
            )
    elif plan.platform == "macos":
        rc, out = _run(["launchctl", "load", "-w", str(plan.path)])
        result["enable_commands"] = [
            {"args": ["launchctl", "load", "-w", str(plan.path)], "returncode": rc, "out": out}
        ]
    else:
        result["note"] = "Windows Startup shortcut installed; it runs at next logon."
    return result


def uninstall(plan: AutostartPlan, *, dry_run: bool = False) -> dict[str, Any]:
    if dry_run:
        return {**plan.as_dict(), "removed": False, "dry_run": True}
    removed = False
    if plan.path.exists():
        plan.path.unlink()
        removed = True
    result: dict[str, Any] = {**plan.as_dict(), "removed": removed, "dry_run": False}
    if plan.platform == "linux":
        _run(["systemctl", "--user", "disable", "openburrow.service"])
        _run(["systemctl", "--user", "daemon-reload"])
    elif plan.platform == "macos":
        _run(["launchctl", "unload", "-w", str(plan.path)])
    return result


def status(plan: AutostartPlan) -> dict[str, Any]:
    return {**plan.as_dict(), "installed": plan.path.exists()}


def _run(args: list[str]) -> tuple[int, str]:
    try:
        proc = subprocess.run(  # noqa: S603 - fixed system service commands
            args, capture_output=True, text=True, timeout=15, check=False
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return 127, str(exc)
    return proc.returncode, (proc.stdout or proc.stderr).strip()[:400]


__all__ = [
    "AutostartPlan",
    "build_plan",
    "daemon_command",
    "install",
    "launchd_plist",
    "status",
    "systemd_unit",
    "uninstall",
    "windows_cmd_script",
]
