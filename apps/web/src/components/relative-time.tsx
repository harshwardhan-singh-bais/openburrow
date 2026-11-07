"use client";

import { formatAbsolute, formatRelative } from "@/lib/format";
import { useNow } from "@/lib/use-now";

/**
 * "4m ago", rendered from the shared `useNow` clock rather than `Date.now()`.
 *
 * Calling `formatRelative` straight in JSX read the clock during render, so the
 * server and the browser printed different seconds and React reported a
 * hydration mismatch. `useNow` is `0` until the client mounts; we show a bare dash
 * for that one frame instead of anything computed against the wrong clock.
 */
export function RelativeTime({ iso }: { iso: string | null | undefined }) {
  const now = useNow();
  // Attributes too: the tooltip is locale/timezone dependent, and the demo
  // fixture's timestamps are themselves derived from each side's `Date.now()`.
  if (!iso || now === 0) return <>—</>;
  return (
    <time dateTime={iso} title={formatAbsolute(iso)}>
      {formatRelative(iso, now)}
    </time>
  );
}
