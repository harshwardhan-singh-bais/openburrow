# Distribution and packaging (item 254)

OpenBurrow ships as one product made of 11 Python workspace packages. Every
distribution channel below installs the same `burrow` entry point and the same
workspace versions; the npm and cargo packages are launchers, not rewrites.

## Build every artifact locally

```bash
uv run python scripts/build_dist.py
```

The command writes:

| Path | Artifact |
|---|---|
| `dist/python/*.whl`, `dist/python/*.tar.gz` | Wheels and sdists for all 11 workspace members |
| `dist/npm/openburrow-*.tgz` | npm launcher tarball |
| `dist/cargo/<os>-<arch>/burrow[.exe]` | Native cargo launcher when `cargo` is installed |
| `dist/homebrew/openburrow.rb` | Homebrew formula |
| `dist/manifest.json` | Version, platform, build statuses, byte sizes, SHA-256 |
| `dist/SHA256SUMS` | Checksum file for release attachment |

A missing optional toolchain (`cargo` or `npm`) is recorded as `skipped` in the
manifest rather than silently omitted. `--assemble-only` hashes already-built
artifacts, which is what the release workflow uses after downloading its
matrix's outputs.

## Channels

### Python (`uv` / `pip`)

```bash
uv tool install openburrow-cli
# or from a built wheelhouse:
uv tool install --find-links dist/python openburrow-cli
```

Offline and air-gapped installations use the same wheelhouse recipe described in
[the deployment guide](README.md#air-gapped).

### npm

The `packaging/npm` package exposes a `burrow` binary that resolves, in order:

1. `OPENBURROW_BIN`
2. a repository-local `.venv/Scripts/burrow.exe` or `.venv/bin/burrow`
3. `OPENBURROW_PYTHON` / `python3` / `python` with `openburrow.cli` installed
4. `uvx --from openburrow-cli burrow`

It never looks up `burrow` on `PATH`, because that entry can be the wrapper
itself and would fork forever.

```bash
npm install -g ./dist/npm/openburrow-0.1.0.tgz
burrow --version
```

### Cargo

The launcher crate in `packaging/cargo` builds a small native binary for each
target platform:

```bash
cargo build --release --manifest-path packaging/cargo/Cargo.toml
```

It uses the same resolution order as the npm wrapper. OpenBurrow itself stays
Python (ADR 0005); the cargo package exists for native distribution and shell
completion convenience, not as a second implementation.

### Homebrew

`packaging/homebrew/openburrow.rb` builds the workspace wheels from the tagged
source archive with `uv` and installs them into a virtualenv. The formula is
copied to `dist/homebrew/openburrow.rb` by the build script and attached to
releases.

```bash
brew install ./dist/homebrew/openburrow.rb
```

## Release workflow

`.github/workflows/release.yml` runs on `v*` tags (and manually via
`workflow_dispatch`):

1. Python job builds the 11 wheels and sdists on Ubuntu, Windows, and macOS.
2. Cargo job builds the native launcher on Ubuntu, Windows, and macOS.
3. npm job packs the launcher tarball.
4. Release job merges the artifacts, runs `build_dist.py --assemble-only`, and
   attaches the manifest, checksums, and all binaries/tarballs to the GitHub
   Release.

## Verification

`packages/openburrow-cli/tests/test_packaging.py` validates the package
manifests and confirms the build script produces a checksummed manifest. The
release job is the cross-platform producer; local builds cover the platforms
whose toolchains are installed.
