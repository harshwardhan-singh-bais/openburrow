# openburrow (cargo)

Native launcher for the Python `burrow` CLI. Build with:

```bash
cargo build --release --manifest-path packaging/cargo/Cargo.toml
```

The binary resolves `OPENBURROW_BIN`, a repository-local `.venv` launcher,
`python -m openburrow.cli.main`, and finally `uvx --from openburrow-cli burrow`.
