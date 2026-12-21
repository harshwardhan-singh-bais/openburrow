import { readdir, stat } from "node:fs/promises";
import path from "node:path";

import { resolveReelsDir } from "@/lib/daemon-bridge";
import { readJsonFile, safeIdOrNull } from "@/lib/reel-files";
import { handle } from "@/lib/http";
import type { ReelBundle, ReelManifest } from "@/types/openburrow";

export const dynamic = "force-dynamic";

/**
 * Every reel on disk, newest first.
 *
 * There is no daemon method for this, and that is not an omission — a reel is a
 * directory of files the daemon already finished writing, so enumerating them is
 * a directory read. Adding a daemon method would mean the daemon had to hold an
 * index of its own output, which is a second source of truth that goes wrong the
 * moment someone copies a reel in or deletes one by hand.
 *
 * The manifest is read for each entry so the list can show the session name,
 * duration and lane count without the caller fetching every bundle. A reel
 * directory without a readable manifest is still listed, with `null` — an
 * interrupted export is a real thing and hiding it would make a failed export
 * look like a reel that was never attempted.
 */

export interface ReelSummary {
  id: string;
  session_id: string | null;
  session_name: string | null;
  duration_s: number | null;
  lane_count: number | null;
  event_count: number | null;
  governance_event_count: number | null;
  exported_at: string | null;
  has_static_viewer: boolean;
  files: number;
  bytes: number;
}

export async function GET(): Promise<Response> {
  return handle(async () => {
    const reelsDir = resolveReelsDir();

    let entries: string[];
    try {
      const dirents = await readdir(reelsDir, { withFileTypes: true });
      entries = dirents.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      // No reels directory yet. An empty list, not an error: nothing has been
      // exported, which is the normal state of a fresh install.
      return { reels: [], directory: reelsDir };
    }

    const summaries: ReelSummary[] = [];
    for (const name of entries) {
      const id = safeIdOrNull(name);
      // A directory whose name is not a valid reel id cannot be fetched by the
      // viewer, so listing it would be a dead link.
      if (id === null) continue;

      const directory = path.join(reelsDir, id);
      const manifest = await readJsonFile<ReelManifest>(path.join(directory, "manifest.json"));
      const bundle = await readJsonFile<ReelBundle>(path.join(directory, "reel.json"));

      let files = 0;
      let bytes = 0;
      let hasStaticViewer = false;
      try {
        const inner = await readdir(directory, { withFileTypes: true });
        for (const dirent of inner) {
          if (!dirent.isFile()) continue;
          files += 1;
          if (dirent.name === "index.html") hasStaticViewer = true;
          try {
            bytes += (await stat(path.join(directory, dirent.name))).size;
          } catch {
            // A file that vanished between readdir and stat contributes zero
            // rather than failing the whole listing.
          }
        }
      } catch {
        // Leave the zeros.
      }

      summaries.push({
        id,
        session_id: manifest?.session_id ?? bundle?.session.id ?? null,
        session_name: manifest?.session_name ?? bundle?.session.name ?? null,
        duration_s: manifest?.duration_seconds ?? bundle?.session.duration_s ?? null,
        lane_count: manifest?.lane_count ?? bundle?.lanes.length ?? null,
        event_count: manifest?.event_count ?? bundle?.timeline.length ?? null,
        governance_event_count: manifest?.governance_event_count ?? null,
        // Was a double cast through an inline object type, because the field
        // was missing from ReelManifest. Adding it to the interface is the
        // actual fix: the cast was a symptom of the mirror having drifted.
        exported_at: manifest?.exported_at ?? null,
        has_static_viewer: hasStaticViewer,
        files,
        bytes,
      });
    }

    // Newest first, by the id when there is no timestamp. Reel ids are
    // directory names chosen by the caller, but the convention the CLI uses is
    // `sess_<ULID>` or an ISO-ish date, both of which sort correctly as strings.
    summaries.sort((a, b) => (b.exported_at ?? b.id).localeCompare(a.exported_at ?? a.id));

    return { reels: summaries, directory: reelsDir };
  });
}
