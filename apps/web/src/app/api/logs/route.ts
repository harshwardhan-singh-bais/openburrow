import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { resolveReelsDir } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Read the tail of the daemon log and per-lane JSONL logs from the runtime dir. */
export async function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const url = new URL(request.url);
    const want = Math.min(1000, Math.max(10, Number(url.searchParams.get("lines") ?? 200)));
    const lane = url.searchParams.get("lane") ?? "";
    const logsDir = path.join(path.dirname(resolveReelsDir()), "logs");
    const target = lane ? path.join(logsDir, `${lane}.jsonl`) : path.join(logsDir, "daemon.log");
    let content = "";
    let exists = false;
    try {
      const info = await stat(target);
      exists = true;
      const text = await readFile(target, "utf8");
      const lines = text.split(/\r?\n/).filter(Boolean);
      content = lines.slice(-want).join("\n");
      return {
        exists,
        path: target,
        bytes: info.size,
        lines: lines.slice(-want),
        content,
        lanes: (await readdir(logsDir)).filter((name) => name.endsWith(".jsonl")),
      };
    } catch {
      return { exists, path: target, bytes: 0, lines: [], content: "", lanes: [] };
    }
  });
}
