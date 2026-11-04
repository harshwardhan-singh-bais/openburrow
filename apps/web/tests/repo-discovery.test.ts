import { mkdirSync, mkdtempSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import { listRepos, resolveRepoRoot, setPinnedRepo } from "@/lib/daemon-bridge";

/**
 * The dashboard must find the daemon the CLI started, wherever `next dev` runs.
 * It was started inside the OpenBurrow checkout, so it looked there, found no
 * daemon, and showed nothing while `burrow` worked fine in the user's project.
 */

function repo(root: string, running: boolean, mtime = 0): string {
  mkdirSync(path.join(root, ".openburrow"), { recursive: true });
  writeFileSync(path.join(root, ".git"), "gitdir: x");
  if (running) {
    const pid = path.join(root, ".openburrow", "burrow.pid");
    writeFileSync(pid, String(process.pid)); // a pid that is certainly alive
    if (mtime) utimesSync(pid, mtime, mtime);
  }
  return root;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("which repo the dashboard shows", () => {
  test("follows the most recently started registered daemon", () => {
    const base = mkdtempSync(path.join(tmpdir(), "ob-discovery-"));
    const older = repo(path.join(base, "older"), true, 1_000);
    const newer = repo(path.join(base, "newer"), true, 2_000);
    const stopped = repo(path.join(base, "stopped"), false);
    const home = path.join(base, "home");
    mkdirSync(home);
    writeFileSync(
      path.join(home, "daemons.json"),
      JSON.stringify({ repos: [{ root: older }, { root: stopped }, { root: newer }] }),
    );
    const elsewhere = repo(path.join(base, "web-checkout"), false);
    vi.stubEnv("OPENBURROW_REPO_ROOT", "");
    vi.stubEnv("OPENBURROW_GLOBAL_HOME", home);
    vi.spyOn(process, "cwd").mockReturnValue(elsewhere);
    expect(resolveRepoRoot()).toBe(path.resolve(newer));
  });

  test("a stale pid file from a crashed daemon is ignored", () => {
    const base = mkdtempSync(path.join(tmpdir(), "ob-discovery-"));
    const crashed = repo(path.join(base, "crashed"), false);
    writeFileSync(path.join(crashed, ".openburrow", "burrow.pid"), "999999");
    const live = repo(path.join(base, "live"), true);
    const home = path.join(base, "home");
    mkdirSync(home);
    writeFileSync(path.join(home, "daemons.json"), JSON.stringify({ repos: [{ root: live }] }));
    vi.stubEnv("OPENBURROW_REPO_ROOT", "");
    vi.stubEnv("OPENBURROW_GLOBAL_HOME", home);
    vi.spyOn(process, "cwd").mockReturnValue(crashed);
    expect(resolveRepoRoot()).toBe(path.resolve(live));
  });

  test("an explicit OPENBURROW_REPO_ROOT still wins", () => {
    const base = mkdtempSync(path.join(tmpdir(), "ob-discovery-"));
    vi.stubEnv("OPENBURROW_REPO_ROOT", base);
    expect(resolveRepoRoot()).toBe(path.resolve(base));
  });

  test("a newer daemon elsewhere beats a live daemon in the cwd", () => {
    // The real bug: `next dev` runs in the OpenBurrow checkout, which had its own
    // daemon, so the dashboard showed that empty room instead of the test repo.
    const base = mkdtempSync(path.join(tmpdir(), "ob-discovery-"));
    const checkout = repo(path.join(base, "openburrow"), true, 1_000);
    const project = repo(path.join(base, "snake"), true, 2_000);
    const home = path.join(base, "home");
    mkdirSync(home);
    writeFileSync(path.join(home, "daemons.json"), JSON.stringify({ repos: [{ root: project }] }));
    vi.stubEnv("OPENBURROW_REPO_ROOT", "");
    vi.stubEnv("OPENBURROW_GLOBAL_HOME", home);
    vi.spyOn(process, "cwd").mockReturnValue(checkout);
    expect(resolveRepoRoot()).toBe(path.resolve(project));
    expect(listRepos().map((r) => r.root)).toEqual([path.resolve(project), path.resolve(checkout)]);
  });

  test("a pinned repo wins, and only known repos can be pinned", () => {
    const base = mkdtempSync(path.join(tmpdir(), "ob-discovery-"));
    const older = repo(path.join(base, "older"), true, 1_000);
    const newer = repo(path.join(base, "newer"), true, 2_000);
    const home = path.join(base, "home");
    mkdirSync(home);
    writeFileSync(
      path.join(home, "daemons.json"),
      JSON.stringify({ repos: [{ root: older }, { root: newer }] }),
    );
    vi.stubEnv("OPENBURROW_REPO_ROOT", "");
    vi.stubEnv("OPENBURROW_GLOBAL_HOME", home);
    vi.spyOn(process, "cwd").mockReturnValue(base);
    expect(setPinnedRepo(path.join(base, "not-a-repo"))).toBeNull();
    expect(setPinnedRepo(older)).toBe(path.resolve(older));
    expect(resolveRepoRoot()).toBe(path.resolve(older));
    setPinnedRepo(null);
    expect(resolveRepoRoot()).toBe(path.resolve(newer));
  });

  test("with nothing running, the most recently used repo wins over the cwd", () => {
    // Overnight the daemon stops; the offline panel must still name the repo
    // the user was working in, not the OpenBurrow checkout `next dev` runs in.
    const base = mkdtempSync(path.join(tmpdir(), "ob-discovery-"));
    const checkout = repo(path.join(base, "openburrow"), false);
    const project = repo(path.join(base, "tictactoe"), false);
    writeFileSync(path.join(checkout, ".openburrow", "burrow.db"), "");
    writeFileSync(path.join(project, ".openburrow", "burrow.db"), "");
    utimesSync(path.join(checkout, ".openburrow", "burrow.db"), 1_000, 1_000);
    utimesSync(path.join(project, ".openburrow", "burrow.db"), 2_000, 2_000);
    const home = path.join(base, "home");
    mkdirSync(home);
    writeFileSync(path.join(home, "daemons.json"), JSON.stringify({ repos: [{ root: project }] }));
    vi.stubEnv("OPENBURROW_REPO_ROOT", "");
    vi.stubEnv("OPENBURROW_GLOBAL_HOME", home);
    vi.spyOn(process, "cwd").mockReturnValue(checkout);
    expect(resolveRepoRoot()).toBe(path.resolve(project));
  });
});
