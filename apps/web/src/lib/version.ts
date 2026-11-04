/** Version of the browser-to-daemon bridge contract. */
export const WEB_API_VERSION = "1";

/** The daemon status endpoint may omit this on older builds. */
export interface VersionedDaemonStatus {
  api_version?: string | null;
}

export function versionMismatch(
  daemonApiVersion: string | null | undefined,
  expected: string = WEB_API_VERSION,
): boolean {
  if (!daemonApiVersion) return false;
  return daemonApiVersion !== expected;
}
