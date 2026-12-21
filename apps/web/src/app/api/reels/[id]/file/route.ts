import { NextResponse } from "next/server";

import { locateReel, readTextFile, reelNotFound, safeIdOrNull } from "@/lib/reel-files";
import { fail } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Serve one file from a reel.
 *
 * `?file=` selects which, defaulting to the bundle. This is what the lane tabs
 * use to pull a `.cast` lazily, and it is why the viewer does not need a
 * separate endpoint per artefact type.
 *
 * The allowlist is not decoration. A caller-supplied filename joined onto a
 * directory path is the classic arbitrary-file-read, and `path.join` will
 * happily resolve `../../../../etc/shadow`. Only the files a reel actually
 * contains are servable, and the check is on the resolved name, not on the
 * raw input.
 */
const SERVABLE = new Set([
  "reel.json",
  "manifest.json",
  "plan.json",
  "audit.json",
  "metrics.json",
  "timeline.json",
  "index.html",
  "README.txt",
]);

/** `lane_01HQ….cast` — the only other thing a reel contains. */
const CAST_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.cast$/;

const CONTENT_TYPES: Record<string, string> = {
  "reel.json": "application/json; charset=utf-8",
  "manifest.json": "application/json; charset=utf-8",
  "plan.json": "application/json; charset=utf-8",
  "audit.json": "application/json; charset=utf-8",
  "metrics.json": "application/json; charset=utf-8",
  "timeline.json": "application/json; charset=utf-8",
  "index.html": "text/html; charset=utf-8",
  "README.txt": "text/plain; charset=utf-8",
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id: rawId } = await params;
  const search = new URL(request.url).searchParams;
  const requested = search.get("file")?.trim() || "reel.json";

  const id = safeIdOrNull(rawId);
  if (id === null) {
    return fail(
      {
        code: "openburrow.web.bad_reel_id",
        message: "that is not a valid reel id",
        context: { reel_id: rawId },
      },
      400,
    );
  }

  const isCast = CAST_NAME.test(requested);
  if (!SERVABLE.has(requested) && !isCast) {
    return fail(
      {
        code: "openburrow.web.file_not_servable",
        message: `a reel does not contain a file called ${requested}`,
        hint: "Use `/api/reels/{id}` to list what the bundle actually contains.",
        context: { requested, reel_id: id, allowed: [...SERVABLE].sort() },
      },
      400,
    );
  }

  const location = await locateReel(id);
  if (!location.directory) {
    // The flat-file layout only ever has the bundle itself.
    if (requested !== "reel.json" || !location.bundleFile) return reelNotFound(id);
    const body = await readTextFile(location.bundleFile);
    if (body === null) return reelNotFound(id);
    return new NextResponse(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const file = `${location.directory}/${requested}`;
  const body = await readTextFile(file);
  if (body === null) {
    return fail(
      {
        code: "openburrow.web.reel_file_missing",
        message: `the reel for ${id} has no ${requested}`,
        context: { reel_id: id, requested, directory: location.directory },
      },
      404,
    );
  }

  // A cast is a text file and is served as one rather than as a download, so the
  // viewer can fetch it with `fetch()` and parse it in the browser.
  const contentType = isCast ? "text/plain; charset=utf-8" : (CONTENT_TYPES[requested] ?? "text/plain; charset=utf-8");

  return new NextResponse(body, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      // `index.html` is the exporter's own viewer and is rendered inside an
      // iframe on the detail page, so it needs framing to be allowed *for this
      // route only* — the app-wide `X-Frame-Options: DENY` still protects
      // everything else. `sandbox` is what keeps an untrusted transcript from
      // reaching out of the frame.
      ...(requested === "index.html"
        ? { "Content-Security-Policy": "sandbox allow-scripts" }
        : {}),
    },
  });
}
