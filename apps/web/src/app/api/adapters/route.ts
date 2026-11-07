import { callDaemon } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Normalised adapter row for the UI. */
interface AdapterRow {
  name: string;
  description: string;
  binary: string;
  installed: boolean;
  available: boolean;
  executable: string | null;
  version: string | null;
  capabilities: Record<string, unknown>;
  extra_skills: string[];
  docs: string | null;
  builtin: boolean;
  supports: string[];
}

/**
 * The harness adapters this machine can run.
 *
 * `describe_all()` reports `installed` + `binary`; the UI vocabulary is
 * `available` + `executable` + `supports`. Normalising here keeps the daemon's
 * wire shape untouched and means a consumer never has to know both names.
 */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const rows = await callDaemon<Array<Record<string, unknown>>>("adapters.list");
    return rows.map((row): AdapterRow => {
      const capabilities =
        row.capabilities && typeof row.capabilities === "object"
          ? (row.capabilities as Record<string, unknown>)
          : {};
      const installed = Boolean(row.installed ?? row.available);
      const supports = Array.isArray(row.supports)
        ? row.supports.map(String)
        : Object.entries(capabilities)
            .filter(([, value]) => value === true)
            .map(([key]) => key);
      return {
        name: typeof row.name === "string" ? row.name : "unknown",
        description: typeof row.description === "string" ? row.description : "",
        binary: typeof row.binary === "string" ? row.binary : "",
        installed,
        available: installed,
        executable:
          typeof row.executable === "string"
            ? row.executable
            : typeof row.binary === "string"
              ? row.binary
              : null,
        version: typeof row.version === "string" ? row.version : null,
        capabilities,
        extra_skills: Array.isArray(row.extra_skills) ? row.extra_skills.map(String) : [],
        docs: typeof row.docs === "string" ? row.docs : null,
        builtin: Boolean(row.builtin),
        supports,
      };
    });
  });
}
