#!/usr/bin/env node
"use strict";

/*
 * npm launcher for the Python `burrow` CLI (roadmap item 254).
 *
 * The product is Python, not a Node rewrite: this package exists so
 * `npm install -g openburrow` gives Node users a working `burrow` command.
 * Resolution is deliberately explicit, and never re-execs `burrow` found on
 * PATH first, because that PATH entry is this wrapper itself and would fork
 * forever.
 */

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const args = process.argv.slice(2);
const isWindows = process.platform === "win32";

// The dashboard ships inside this package (see scripts/bundle-web.mjs); point
// `burrow web` at it so pip and npm installs serve the same build.
const bundledWeb = path.join(__dirname, "..", "web", "server.js");
const webEnv = fs.existsSync(bundledWeb)
  ? { OPENBURROW_WEB_SERVER: bundledWeb, OPENBURROW_NODE: process.execPath }
  : {};

function run(command, commandArgs, extraEnv) {
  const result = spawnSync(command, commandArgs, {
    stdio: "inherit",
    env: { ...process.env, ...webEnv, ...(extraEnv || {}) },
  });
  if (result.error && result.error.code === "ENOENT") {
    return null;
  }
  if (result.error) {
    console.error(`burrow: failed to launch ${command}: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status === null ? 1 : result.status);
}

function looksLikeSelf(candidate) {
  try {
    return fs.realpathSync(candidate) === fs.realpathSync(__filename);
  } catch (_err) {
    return false;
  }
}

function findInRepoVenv() {
  // Useful when the npm package is used inside an OpenBurrow checkout without
  // a global install: .venv/Scripts/burrow.exe (Windows) or .venv/bin/burrow.
  let dir = process.cwd();
  for (let depth = 0; depth < 8; depth += 1) {
    const candidates = isWindows
      ? [path.join(dir, ".venv", "Scripts", "burrow.exe"), path.join(dir, ".venv", "Scripts", "burrow.cmd")]
      : [path.join(dir, ".venv", "bin", "burrow")];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && !looksLikeSelf(candidate)) {
        return candidate;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

function findPython() {
  const configured = process.env.OPENBURROW_PYTHON;
  if (configured && fs.existsSync(configured)) {
    return { command: configured, prefix: [] };
  }
  const names = isWindows ? ["py", "python", "python3"] : ["python3", "python"];
  for (const name of names) {
    const check = spawnSync(
      isWindows && name === "py" ? "py" : name,
      isWindows && name === "py" ? ["-3", "-c", "import openburrow.cli"] : ["-c", "import openburrow.cli"],
      { stdio: "ignore" },
    );
    if (check.status === 0) {
      return { command: name, prefix: isWindows && name === "py" ? ["-3"] : [] };
    }
  }
  return null;
}

function main() {
  const explicit = process.env.OPENBURROW_BIN;
  if (explicit) {
    const code = run(explicit, args);
    if (code !== null) {
      return;
    }
    console.error(`burrow: OPENBURROW_BIN points at a missing executable: ${explicit}`);
    process.exit(1);
  }

  const venvBinary = findInRepoVenv();
  if (venvBinary) {
    run(venvBinary, args);
    return;
  }

  const python = findPython();
  if (python) {
    run(python.command, [...python.prefix, "-m", "openburrow.cli.main", ...args]);
    return;
  }

  // Last resort: let uv fetch the Python distribution on first use. `uvx` is
  // the same resolver the repository documents elsewhere, so Node installs
  // and source installs converge on one CLI instead of drifting.
  for (const uvx of ["uvx", "uv"]) {
    const uvArgs = uvx === "uv" ? ["tool", "run", "--from", "openburrow-cli", "burrow", ...args] : ["--from", "openburrow-cli", "burrow", ...args];
    const code = run(uvx, uvArgs);
    if (code !== null) {
      return;
    }
  }

  console.error(
    "burrow: no OpenBurrow installation found.\n" +
      "Install the Python CLI first:\n" +
      "  uv tool install openburrow-cli        # or: pip install openburrow-cli\n" +
      "or set OPENBURROW_BIN / OPENBURROW_PYTHON to an existing installation.",
  );
  process.exit(127);
}

main();
