"""Minimal stdin/stdout stub harness: echoes each prompt line back."""

from __future__ import annotations

import sys


def main() -> None:
    for line in sys.stdin:
        prompt = line.strip()
        if not prompt:
            continue
        sys.stdout.write(f"echo: {prompt}\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
