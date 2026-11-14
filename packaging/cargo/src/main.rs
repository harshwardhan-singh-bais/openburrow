//! Native launcher for `burrow` (roadmap item 254).
//!
//! OpenBurrow is Python by design (ADR 0005). This crate exists so cargo users
//! get a small, signed, cross-platform `burrow` binary that locates the real
//! CLI instead of asking them to remember a venv path. It never re-execs a
//! `burrow` that resolves to itself, which is the infinite-fork bug a naive
//! PATH lookup would create.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{exit, Command};

fn is_self(candidate: &Path) -> bool {
    let Ok(current) = env::current_exe() else {
        return false;
    };
    let Ok(a) = fs::canonicalize(candidate) else {
        return false;
    };
    let Ok(b) = fs::canonicalize(current) else {
        return false;
    };
    a == b
}

fn repo_venv_binary() -> Option<PathBuf> {
    let mut dir = env::current_dir().ok()?;
    for _ in 0..8 {
        let candidates = if cfg!(windows) {
            vec![
                dir.join(".venv").join("Scripts").join("burrow.exe"),
                dir.join(".venv").join("Scripts").join("burrow.cmd"),
            ]
        } else {
            vec![dir.join(".venv").join("bin").join("burrow")]
        };
        for candidate in candidates {
            if candidate.is_file() && !is_self(&candidate) {
                return Some(candidate);
            }
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

fn python_module_command() -> Option<Command> {
    let names: Vec<(&str, Vec<&str>)> = if cfg!(windows) {
        vec![
            ("py", vec!["-3", "-c", "import openburrow.cli"]),
            ("python", vec!["-c", "import openburrow.cli"]),
            ("python3", vec!["-c", "import openburrow.cli"]),
        ]
    } else {
        vec![
            ("python3", vec!["-c", "import openburrow.cli"]),
            ("python", vec!["-c", "import openburrow.cli"]),
        ]
    };
    for (name, check_args) in names {
        let ok = Command::new(name)
            .args(&check_args)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            let mut cmd = Command::new(name);
            if cfg!(windows) && name == "py" {
                cmd.arg("-3");
            }
            cmd.args(["-m", "openburrow.cli.main"]);
            return Some(cmd);
        }
    }
    None
}

fn run(mut command: Command) {
    let args: Vec<String> = env::args().skip(1).collect();
    let status = command.args(&args).status();
    match status {
        Ok(s) => exit(s.code().unwrap_or(1)),
        Err(err) => {
            eprintln!("burrow: failed to launch CLI: {err}");
            exit(1);
        }
    }
}

fn main() {
    if let Ok(explicit) = env::var("OPENBURROW_BIN") {
        let mut cmd = Command::new(&explicit);
        run_with_missing(cmd, &explicit);
    }

    if let Some(binary) = repo_venv_binary() {
        run(Command::new(binary));
    }

    if let Some(cmd) = python_module_command() {
        let mut cmd = cmd;
        let args: Vec<String> = env::args().skip(1).collect();
        match cmd.args(&args).status() {
            Ok(s) => exit(s.code().unwrap_or(1)),
            Err(err) => {
                eprintln!("burrow: failed to launch Python module: {err}");
                exit(1);
            }
        }
    }

    if let Ok(python) = env::var("OPENBURROW_PYTHON") {
        let mut cmd = Command::new(python);
        cmd.args(["-m", "openburrow.cli.main"]);
        run(cmd);
    }

    for (uvx, args) in [
        ("uvx", vec!["--from", "openburrow-cli", "burrow"]),
        ("uv", vec!["tool", "run", "--from", "openburrow-cli", "burrow"]),
    ] {
        let probe = Command::new(uvx)
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        if probe.map(|s| s.success()).unwrap_or(false) {
            let mut cmd = Command::new(uvx);
            cmd.args(&args);
            run(cmd);
        }
    }

    eprintln!(
        "burrow: no OpenBurrow installation found.\n\
         Install the Python CLI with `uv tool install openburrow-cli` or `pip install openburrow-cli`, \
         or set OPENBURROW_BIN / OPENBURROW_PYTHON."
    );
    exit(127);
}

fn run_with_missing(mut cmd: Command, explicit: &str) {
    let args: Vec<String> = env::args().skip(1).collect();
    match cmd.args(&args).status() {
        Ok(s) => exit(s.code().unwrap_or(1)),
        Err(err) => {
            eprintln!("burrow: OPENBURROW_BIN ({explicit}) could not run: {err}");
            exit(1);
        }
    }
}
