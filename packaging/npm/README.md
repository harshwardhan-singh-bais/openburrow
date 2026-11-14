# openburrow (npm)

Launcher package for the Python `burrow` CLI. It resolves, in order:

1. `OPENBURROW_BIN`
2. a repository-local `.venv/Scripts/burrow.exe` or `.venv/bin/burrow`
3. `OPENBURROW_PYTHON` / `python3` / `python` with `openburrow.cli` installed
4. `uvx --from openburrow-cli burrow`

The Python CLI itself is installed with `uv tool install openburrow-cli` or
`pip install openburrow-cli`. This package performs no native compilation.
