import { listRepos, pinnedRepo, resolveRepoRoot, setPinnedRepo } from "@/lib/daemon-bridge";
import { fail, handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/** The repos the dashboard can show, which one it shows, and whether that was picked. */
export async function GET(): Promise<Response> {
  return handle(async () => ({
    repos: listRepos(),
    current: resolveRepoRoot(),
    pinned: pinnedRepo(),
    from_env: Boolean(process.env.OPENBURROW_REPO_ROOT?.trim()),
  }));
}

/** Pin the dashboard to `{ root }`, or go back to automatic with `{ root: null }`. */
export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const root = body.value.root;
  if (root !== null && typeof root !== "string") {
    return fail(
      { code: "openburrow.web.bad_field", message: "root must be a string or null", context: {} },
      400,
    );
  }
  if (root === null) return handle(async () => ({ pinned: setPinnedRepo(null) }));
  const pinned = setPinnedRepo(root);
  if (!pinned) {
    return fail(
      {
        code: "openburrow.web.unknown_repo",
        message: "that repo is not one the dashboard knows",
        hint: "Run `burrow init` in it, then pick it from the list.",
        context: { root },
      },
      404,
    );
  }
  return handle(async () => ({ pinned }));
}
