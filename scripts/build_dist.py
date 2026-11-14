#!/usr/bin/env python3
"""Build cross-platform OpenBurrow distribution artifacts (roadmap item 254).

Collects the 11 Python wheels/sdists, the npm launcher tarball, the native cargo
launcher binary (when cargo is installed), the Homebrew formula, and a
`manifest.json` with SHA-256 checksums. The manifest is the release contract:
an artifact that is not listed and hashed there is not part of the release.

Usage:
    python scripts/build_dist.py [--out dist] [--skip-python] [--skip-npm]
                                 [--skip-cargo] [--assemble-only]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION_FILE = ROOT / "packages/openburrow-core/src/openburrow/core/version.py"


def version() -> str:
    text = VERSION_FILE.read_text(encoding="utf-8")
    for line in text.splitlines():
        if line.startswith("__version__"):
            return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit("could not read __version__")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run(command: list[str], *, cwd: Path = ROOT) -> None:
    print("+", " ".join(command))
    subprocess.run(command, cwd=cwd, check=True)  # noqa: S603 - local build tools


def which(name: str) -> str | None:
    return shutil.which(name)


def artifact_record(path: Path, *, kind: str) -> dict[str, object]:
    return {
        "kind": kind,
        "path": path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else str(path),
        "size": path.stat().st_size,
        "sha256": sha256(path),
    }


def build_python(out: Path) -> list[dict[str, object]]:
    target = out / "python"
    target.mkdir(parents=True, exist_ok=True)
    if which("uv") is None:
        raise SystemExit("uv is required to build Python wheels")
    run(["uv", "build", "--all", "--out-dir", str(target)])
    return [
        artifact_record(path, kind="python")
        for path in sorted(target.iterdir())
        if path.suffix in {".whl", ".gz"} or path.name.endswith(".tar.gz")
    ]


def build_npm(out: Path) -> dict[str, object]:
    target = out / "npm"
    target.mkdir(parents=True, exist_ok=True)
    npm = which("npm")
    if npm is None:
        return {"skipped": "npm not installed on PATH"}
    run([npm, "pack", str(ROOT / "packaging/npm"), "--pack-destination", str(target)])
    archives = sorted(target.glob("*.tgz"), key=lambda p: p.stat().st_mtime)
    if not archives:
        raise SystemExit("npm pack produced no tarball")
    return artifact_record(archives[-1], kind="npm")


def build_cargo(out: Path, *, skip: bool) -> dict[str, object]:
    if skip:
        return {"skipped": "--skip-cargo"}
    cargo = which("cargo")
    if cargo is None:
        return {"skipped": "cargo not installed on PATH"}
    manifest = ROOT / "packaging/cargo/Cargo.toml"
    run([cargo, "build", "--release", "--manifest-path", str(manifest)])
    binary = (
        ROOT
        / "packaging/cargo/target/release"
        / ("burrow.exe" if platform.system() == "Windows" else "burrow")
    )
    if not binary.exists():
        raise SystemExit(f"cargo build succeeded but {binary} is missing")
    platform_dir = out / "cargo" / f"{platform.system().lower()}-{platform.machine().lower()}"
    platform_dir.mkdir(parents=True, exist_ok=True)
    destination = platform_dir / binary.name
    shutil.copy2(binary, destination)
    return artifact_record(destination, kind="cargo")


def copy_homebrew(out: Path) -> dict[str, object]:
    target = out / "homebrew"
    target.mkdir(parents=True, exist_ok=True)
    destination = target / "openburrow.rb"
    shutil.copy2(ROOT / "packaging/homebrew/openburrow.rb", destination)
    return artifact_record(destination, kind="homebrew")


def collect_existing(out: Path) -> list[dict[str, object]]:
    records: list[dict[str, object]] = []
    for path in sorted(out.rglob("*")):
        if not path.is_file():
            continue
        if path.name in {"manifest.json", "SHA256SUMS"}:
            continue
        if path.is_relative_to(out / "python"):
            kind = "python"
        elif path.is_relative_to(out / "npm"):
            kind = "npm"
        elif path.is_relative_to(out / "cargo"):
            kind = "cargo"
        elif path.is_relative_to(out / "homebrew"):
            kind = "homebrew"
        else:
            kind = "other"
        records.append(artifact_record(path, kind=kind))
    return records


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default="dist", help="Output directory (default: dist).")
    parser.add_argument("--skip-python", action="store_true")
    parser.add_argument("--skip-npm", action="store_true")
    parser.add_argument("--skip-cargo", action="store_true")
    parser.add_argument(
        "--assemble-only",
        action="store_true",
        help="Hash existing artifacts under --out instead of building them.",
    )
    args = parser.parse_args()

    out = (ROOT / args.out).resolve() if not Path(args.out).is_absolute() else Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    ver = version()

    if args.assemble_only:
        artifacts = collect_existing(out)
        statuses: dict[str, object] = {}
    else:
        statuses = {}
        artifacts = []
        if not args.skip_python:
            artifacts.extend(build_python(out))
            statuses["python"] = "built"
        else:
            statuses["python"] = "skipped"
        if not args.skip_npm:
            npm_record = build_npm(out)
            statuses["npm"] = npm_record
            if "sha256" in npm_record:
                artifacts.append(npm_record)
        else:
            statuses["npm"] = "skipped"
        cargo_record = build_cargo(out, skip=args.skip_cargo)
        statuses["cargo"] = cargo_record
        if "sha256" in cargo_record:
            artifacts.append(cargo_record)
        brew = copy_homebrew(out)
        statuses["homebrew"] = "copied"
        artifacts.append(brew)

    manifest = {
        "name": "openburrow",
        "version": ver,
        "built_at": datetime.now(UTC).isoformat(),
        "platform": {
            "system": platform.system(),
            "machine": platform.machine(),
            "python": platform.python_version(),
        },
        "statuses": statuses,
        "artifacts": artifacts,
    }
    manifest_path = out / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )

    checksum_lines = [f"{item['sha256']}  {Path(str(item['path'])).name}" for item in artifacts]
    (out / "SHA256SUMS").write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")

    print(f"\nBuilt {len(artifacts)} artifact(s) for OpenBurrow {ver}")
    print(f"manifest: {manifest_path}")
    print(f"checksums: {out / 'SHA256SUMS'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
