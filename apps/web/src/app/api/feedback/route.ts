import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { resolveReelsDir, resolveRepoRoot } from "@/lib/daemon-bridge";
import { fail, handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Store a scrubbed bug-report snapshot locally under `.openburrow/feedback/`. */
export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const summary = typeof body.value.summary === "string" ? body.value.summary.trim() : "";
  if (!summary) {
    return fail(
      { code: "openburrow.web.missing_field", message: "describe the problem first", context: { field: "summary" } },
      400,
    );
  }
  const snapshot = body.value.snapshot ?? {};
  return handle(async () => {
    const directory = path.join(path.dirname(resolveReelsDir()), "feedback");
    await mkdir(directory, { recursive: true });
    const id = `feedback-${Date.now()}`;
    const target = path.join(directory, `${id}.json`);
    await writeFile(
      target,
      JSON.stringify(
        { id, created_at: new Date().toISOString(), repo: resolveRepoRoot(), summary, snapshot },
        null,
        2,
      ),
      "utf8",
    );
    return { id, path: target, stored: true };
  });
}
