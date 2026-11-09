import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

interface RegistryEntry {
  name?: string;
  version?: string;
  harnesses?: string[];
  description?: string;
  docs?: string;
  trust?: string;
}

/** Community adapter registry (configured by OPENBURROW_ADAPTER_REGISTRY_URL). */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const url = process.env.OPENBURROW_ADAPTER_REGISTRY_URL?.trim() ?? "";
    if (!url) {
      return { configured: false, url: "", adapters: [], reason: "OPENBURROW_ADAPTER_REGISTRY_URL is not set" };
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store" });
      if (!response.ok) {
        return { configured: true, url, adapters: [], reason: `registry returned HTTP ${response.status}` };
      }
      const parsed: unknown = await response.json();
      const raw = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { adapters?: unknown }).adapters)
          ? (parsed as { adapters: unknown[] }).adapters
          : [];
      const adapters: RegistryEntry[] = raw
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
        .map((item) => ({
          name: typeof item.name === "string" ? item.name : "unknown",
          version: typeof item.version === "string" ? item.version : undefined,
          harnesses: Array.isArray(item.harnesses) ? item.harnesses.map(String) : [],
          description: typeof item.description === "string" ? item.description : undefined,
          docs: typeof item.docs === "string" ? item.docs : undefined,
          trust: typeof item.trust === "string" ? item.trust : "unverified",
        }));
      return { configured: true, url, adapters, reason: "" };
    } catch (cause) {
      return {
        configured: true,
        url,
        adapters: [],
        reason: cause instanceof Error ? cause.message : "registry fetch failed",
      };
    }
  });
}
