"use client";

import { useCallback, useMemo } from "react";

import { useLocalStorage } from "@/lib/local-storage";

export type PerformanceMode = "3d" | "2d" | "static";
export type WorldSkin = "burrow" | "space" | "village";

export interface Preferences {
  sound: boolean;
  reducedMotion: boolean;
  colorblindPalette: boolean;
  performance: PerformanceMode;
  defaultView: "world" | "pro";
  skin: WorldSkin;
  timezone: "local" | "utc";
  density: "comfortable" | "compact";
  tourDone: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  sound: false,
  reducedMotion: false,
  colorblindPalette: false,
  performance: "3d",
  defaultView: "world",
  skin: "burrow",
  timezone: "local",
  density: "comfortable",
  tourDone: false,
};

function parsePreferences(raw: string | null): Preferences {
  if (!raw) return DEFAULT_PREFERENCES;
  try {
    const parsed = JSON.parse(raw) as Partial<Preferences>;
    return {
      ...DEFAULT_PREFERENCES,
      ...parsed,
      performance:
        parsed.performance === "2d" || parsed.performance === "static"
          ? parsed.performance
          : "3d",
      defaultView: parsed.defaultView === "pro" ? "pro" : "world",
      skin:
        parsed.skin === "space" || parsed.skin === "village" ? parsed.skin : "burrow",
      timezone: parsed.timezone === "utc" ? "utc" : "local",
      density: parsed.density === "compact" ? "compact" : "comfortable",
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function usePreferences(): {
  preferences: Preferences;
  update: (patch: Partial<Preferences>) => void;
  reset: () => void;
} {
  const [raw, setRaw] = useLocalStorage("openburrow.preferences");
  const preferences = useMemo(() => parsePreferences(raw), [raw]);
  const update = useCallback(
    (patch: Partial<Preferences>) => {
      const next = { ...parsePreferences(raw), ...patch };
      setRaw(JSON.stringify(next));
    },
    [raw, setRaw],
  );
  const reset = useCallback(() => {
    setRaw(JSON.stringify(DEFAULT_PREFERENCES));
  }, [setRaw]);
  return { preferences, update, reset };
}
