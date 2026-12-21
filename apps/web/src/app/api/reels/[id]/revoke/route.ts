import { unlink } from "node:fs/promises";
import path from "node:path";

import { handle } from "@/lib/http";
import { locateReel, safeIdOrNull } from "@/lib/reel-files";

export const dynamic = "force-dynamic";

/** Revoke a signed share: delete the owner-only secret beside the bundle. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id: rawId } = await params;
  const id = safeIdOrNull(rawId);
  if (!id) return handle(async () => ({ revoked: false, reason: "invalid reel id" }));
  return handle(async () => {
    const location = await locateReel(id);
    if (!location.directory) return { revoked: false, reason: "reel directory not found" };
    const secretPath = path.join(location.directory, "share.secret");
    try {
      await unlink(secretPath);
      return { revoked: true, id, secret: secretPath };
    } catch {
      return { revoked: false, id, reason: "no active share secret" };
    }
  });
}
