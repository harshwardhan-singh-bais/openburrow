import {
  listReelFiles,
  locateReel,
  readJsonFile,
  readTextFile,
  reelNotFound,
  safeIdOrNull,
} from "@/lib/reel-files";
import { fail, handle } from "@/lib/http";
import type { ReelBundle, ReelManifest } from "@/types/openburrow";

export const dynamic = "force-dynamic";

/**
 * The reel bundle for a session.
 *
 * Returns everything the viewer needs in one response — the bundle, the
 * manifest, and the file inventory — because a replay viewer that makes four
 * round trips before it can draw its first frame is a viewer that flickers.
 *
 * The casts themselves are deliberately **not** included. A `.cast` per lane is
 * routinely hundreds of kilobytes each, and the viewer fetches them lazily per
 * lane, on the tab you actually open. Bundling them here would make the initial
 * payload of a ten-lane session the largest thing the app ever sends.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id: rawId } = await params;

  const id = safeIdOrNull(rawId);
  if (id === null) {
    return fail(
      {
        code: "openburrow.web.bad_reel_id",
        message: "that is not a valid reel id",
        hint: "Reel ids are directory names: letters, digits, dots, underscores and hyphens.",
        context: { reel_id: rawId },
      },
      400,
    );
  }

  const location = await locateReel(id);
  if (!location.directory && !location.bundleFile) return reelNotFound(id);

  const bundleFile = location.directory
    ? `${location.directory}/reel.json`
    : (location.bundleFile as string);

  const bundle = await readJsonFile<ReelBundle>(bundleFile);
  if (bundle === null) {
    // The directory exists but there is no readable `reel.json` in it. That is a
    // different failure from "no reel", and saying so saves someone from
    // re-exporting a reel that is already there but half-written.
    return fail(
      {
        code: "openburrow.web.reel_unreadable",
        message: `the reel for ${id} exists but its reel.json could not be read`,
        hint: "The export may have been interrupted. Re-run `burrow reel export`.",
        context: { reel_id: id, expected: bundleFile },
      },
      502,
    );
  }

  return handle(async () => {
    const manifest = location.directory
      ? await readJsonFile<ReelManifest>(`${location.directory}/manifest.json`)
      : null;

    const files = location.directory ? await listReelFiles(location.directory) : [];

    // `index.html` is the exporter's own self-contained viewer. If it is there,
    // the detail page offers a link to it — the static export is often the
    // better artefact to hand to someone, and re-implementing it in React
    // should be an alternative rather than a replacement.
    const hasStaticViewer = files.some((file) => file.name === "index.html");

    const readme = location.directory ? await readTextFile(`${location.directory}/README.txt`) : null;

    return {
      id,
      directory: location.directory,
      bundle,
      manifest,
      files,
      has_static_viewer: hasStaticViewer,
      readme,
    };
  });
}
