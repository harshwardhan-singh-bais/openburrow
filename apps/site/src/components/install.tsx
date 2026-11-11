"use client";
import { useState } from "react";

// The CLI is a Python package; the npm package is a launcher that also ships the
// dashboard, so all three tabs end at the same `burrow` command.
const WAYS = [
  { id: "uv", label: "uv", cmd: "uv tool install openburrow-cli" },
  { id: "pipx", label: "pipx", cmd: "pipx install openburrow-cli" },
  { id: "npm", label: "npm", cmd: "npm i -g openburrow" },
] as const;

export function Install() {
  const [way, setWay] = useState<(typeof WAYS)[number]["id"]>("uv");
  const [done, setDone] = useState(false);
  const current = WAYS.find((w) => w.id === way) ?? WAYS[0];

  async function copy() {
    try {
      await navigator.clipboard.writeText(current.cmd);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      setDone(false);
    }
  }

  return (
    <div className="well">
      <div className="well__tabs" role="tablist" aria-label="Install with">
        {WAYS.map((w) => (
          <button
            key={w.id}
            type="button"
            role="tab"
            aria-selected={w.id === way}
            onClick={() => setWay(w.id)}
          >
            {w.label}
          </button>
        ))}
      </div>
      <div className="well__line" role="tabpanel">
        <code>{current.cmd}</code>
        <button className="copy" type="button" onClick={copy} data-done={done} aria-live="polite">
          {done ? "copied" : "copy"}
        </button>
      </div>
    </div>
  );
}
