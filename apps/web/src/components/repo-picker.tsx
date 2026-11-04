"use client";

import { ChevronDown, FolderGit2 } from "lucide-react";
import { useState } from "react";

import { repos } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

const AUTO = "__auto__";

function folderName(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root;
}

/**
 * Which repo's daemon the dashboard shows, and a way to change it.
 *
 * Several repos can each run a daemon. Guessing silently is how the dashboard
 * showed an empty room for the wrong repo, so the choice is always on screen.
 */
export function RepoPicker() {
  const state = usePoll((signal) => repos.list(signal), { intervalMs: 10_000 });
  const [busy, setBusy] = useState(false);
  const data = state.data;
  if (!data) return null;

  const onPick = async (value: string) => {
    setBusy(true);
    try {
      await repos.pin(value === AUTO ? null : value);
      // Session ids belong to one repo's database, so start from the top. A full
      // reload, not router.push: every poll and cached session must be dropped.
      window.location.replace(window.location.origin);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative hidden min-w-0 md:block">
      <label htmlFor="repo-picker" className="sr-only">
        Repository
      </label>
      <FolderGit2 className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <select
        id="repo-picker"
        value={data.pinned ?? AUTO}
        onChange={(event) => void onPick(event.target.value)}
        disabled={busy || data.from_env}
        title={
          data.from_env
            ? `Fixed by OPENBURROW_REPO_ROOT: ${data.current}`
            : `Showing ${data.current}`
        }
        className="h-9 max-w-[11rem] appearance-none truncate rounded-full border border-input bg-card pl-7 pr-8 text-sm outline-none focus:ring-2 focus:ring-ring disabled:opacity-90"
      >
        <option value={AUTO}>
          {data.pinned ? "Automatic" : `${folderName(data.current)} (auto)`}
        </option>
        {data.repos.map((repo) => (
          <option key={repo.root} value={repo.root}>
            {repo.running ? "● " : "○ "}
            {folderName(repo.root)}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}
