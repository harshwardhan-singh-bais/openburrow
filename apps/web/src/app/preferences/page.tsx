"use client";

import { useState } from "react";
import { Play, RotateCcw, SlidersHorizontal } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/input";
import { useLocalStorage } from "@/lib/local-storage";
import { usePreferences, type PerformanceMode } from "@/lib/preferences";

function Toggle({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
      <div className="min-w-0">
        <Label htmlFor={id} className="text-foreground">
          {label}
        </Label>
        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
      </div>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-1 size-4 accent-state-working"
      />
    </div>
  );
}

export default function PreferencesPage() {
  const { preferences, update, reset } = usePreferences();
  const [theme, setTheme] = useLocalStorage("openburrow.theme");
  const { refreshSnapshot } = useSession();
  const [message, setMessage] = useState("");

  const playChime = () => {
    try {
      const AudioCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      const context = new AudioCtor();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 660;
      gain.gain.value = 0.04;
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.12);
    } catch {
      setMessage("Audio could not start in this browser context.");
    }
  };

  const exportPreferences = () => {
    const keys = [
      "openburrow.preferences",
      "openburrow.theme",
      "openburrow.session",
      "openburrow.view",
    ];
    const data: Record<string, string | null> = {};
    for (const key of keys) data[key] = window.localStorage.getItem(key);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "openburrow-preferences.json";
    anchor.click();
    URL.revokeObjectURL(url);
    setMessage("Preferences exported.");
  };

  const clearLocal = () => {
    try {
      const keys = [
        "openburrow.preferences",
        "openburrow.theme",
        "openburrow.session",
        "openburrow.view",
        "openburrow.setupDone",
        "openburrow.worldSeen",
      ];
      for (const key of keys) window.localStorage.removeItem(key);
      setMessage("Local dashboard preferences cleared. Reload to see defaults.");
      refreshSnapshot();
    } catch {
      setMessage("Local storage is unavailable in this browser mode.");
    }
  };

  const currentTheme = theme === "light" || theme === "dark" || theme === "system" ? theme : "system";

  return (
    <SessionPage
      title="Preferences"
      description="Local-only settings for this browser. Nothing here is sent to the daemon or to a relay."
      actions={
        <Button variant="outline" size="sm" onClick={reset}>
          <RotateCcw className="size-3.5" /> Reset defaults
        </Button>
      }
    >
      {message ? (
        <div className="rounded-lg border border-state-done/40 bg-state-done/10 px-3 py-2 text-xs text-state-done">
          {message}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <SlidersHorizontal className="size-4" /> Appearance and motion
            </CardTitle>
            <CardDescription>Reduced motion disables CSS transitions and 3D camera drift for this browser.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="pref-theme">Theme</Label>
              <select
                id="pref-theme"
                value={currentTheme}
                onChange={(event) => setTheme(event.target.value)}
                className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </div>
            <Toggle
              id="pref-reduced-motion"
              label="Reduced motion"
              description="Stops non-essential transitions and animated world effects."
              checked={preferences.reducedMotion}
              onChange={(value) => update({ reducedMotion: value })}
            />
            <Toggle
              id="pref-colorblind"
              label="High-contrast harness shapes"
              description="Forces the shape-plus-glyph harness marks to full contrast in lists and the World."
              checked={preferences.colorblindPalette}
              onChange={(value) => update({ colorblindPalette: value })}
            />
            <div className="space-y-1">
              <Label htmlFor="pref-density">Density</Label>
              <select
                id="pref-density"
                value={preferences.density}
                onChange={(event) =>
                  update({ density: event.target.value === "compact" ? "compact" : "comfortable" })
                }
                className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
              >
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact</option>
              </select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>World and session defaults</CardTitle>
            <CardDescription>Controls how the voxel World renders and which view opens first.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="pref-perf">World rendering</Label>
              <select
                id="pref-perf"
                value={preferences.performance}
                onChange={(event) =>
                  update({ performance: event.target.value as PerformanceMode })
                }
                className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
              >
                <option value="3d">3D voxel scene (WebGL)</option>
                <option value="2d">2D roster (fallback)</option>
                <option value="static">Static roster (no animation)</option>
              </select>
            </div>
            {/* Season and time of day are set on the World map itself. */}
            <div className="space-y-1">
              <Label htmlFor="pref-view">Default view</Label>
              <select
                id="pref-view"
                value={preferences.defaultView}
                onChange={(event) =>
                  update({ defaultView: event.target.value === "pro" ? "pro" : "world" })
                }
                className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
              >
                <option value="world">World</option>
                <option value="pro">Pro dashboard</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="pref-tz">Timestamps</Label>
              <select
                id="pref-tz"
                value={preferences.timezone}
                onChange={(event) =>
                  update({ timezone: event.target.value === "utc" ? "utc" : "local" })
                }
                className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
              >
                <option value="local">Local time</option>
                <option value="utc">UTC</option>
              </select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Sound</CardTitle>
            <CardDescription>A short Web Audio chime when a new alert arrives.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Toggle
              id="pref-sound"
              label="Alert chime"
              description="Off by default; plays only for new actionable alerts."
              checked={preferences.sound}
              onChange={(value) => update({ sound: value })}
            />
            <Button variant="outline" size="sm" onClick={playChime}>
              <Play className="size-3.5" /> Test chime
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Local data</CardTitle>
            <CardDescription>Everything the dashboard stores is in localStorage.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Button variant="outline" size="sm" onClick={exportPreferences}>
              Export preferences JSON
            </Button>
            <Button variant="outline" size="sm" onClick={clearLocal}>
              Clear local settings
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                update({ tourDone: false });
                setMessage("World tour reset.");
              }}
            >
              Reset World tour
            </Button>
          </CardContent>
        </Card>
      </div>
    </SessionPage>
  );
}
