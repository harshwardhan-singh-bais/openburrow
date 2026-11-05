#!/usr/bin/env node
// Build the dashboard as a Next.js standalone server and copy it into
// packaging/npm/web, so the npm package can run `burrow web` with no install step.
// Runs as `prepack`; `npm pack` / `npm publish` therefore always ship a fresh build.
import { execSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "..");
const app = path.resolve(pkg, "..", "..", "apps", "web");
const out = path.join(pkg, "web");

if (process.env.OPENBURROW_SKIP_WEB_BUILD !== "1") {
  execSync("npm ci", { cwd: app, stdio: "inherit" });
  execSync("npx next build", {
    cwd: app,
    stdio: "inherit",
    env: { ...process.env, OPENBURROW_WEB_STANDALONE: "1", NEXT_TELEMETRY_DISABLED: "1" },
  });
}

const standalone = path.join(app, ".next", "standalone");
if (!existsSync(path.join(standalone, "server.js"))) {
  console.error("bundle-web: no standalone build at", standalone);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
cpSync(standalone, out, { recursive: true });
// Next leaves static assets and public/ out of the standalone folder on purpose
// (a CDN usually serves them); the local server must serve them itself.
cpSync(path.join(app, ".next", "static"), path.join(out, ".next", "static"), { recursive: true });
if (existsSync(path.join(app, "public"))) {
  cpSync(path.join(app, "public"), path.join(out, "public"), { recursive: true });
}
console.log("bundle-web: dashboard ready in", out);
