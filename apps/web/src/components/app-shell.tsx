"use client";

import { useEffect, useRef, useState } from "react";

import { ActivityPillar } from "@/components/activity-pillar";
import { CommandPalette } from "@/components/command-palette";
import { ConnectionBanner } from "@/components/connection-banner";
import { Sidebar } from "@/components/sidebar";
import { useSession } from "@/components/session-provider";
import { Topbar } from "@/components/topbar";
import { usePreferences } from "@/lib/preferences";

/**
 * The chrome around every page.
 *
 * Desktop gets a persistent left rail and a sticky topbar; below `lg` the rail
 * becomes a drawer. Keyboard `P` and `W` switch between Pro and World views from
 * anywhere outside a text field, so the dense view is always one keypress away,
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { setViewMode, alerts } = useSession();
  const { preferences } = usePreferences();
  const alertCountRef = useRef(alerts.length);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.reducedMotion = String(preferences.reducedMotion);
    root.dataset.density = preferences.density;
    root.dataset.colorblind = String(preferences.colorblindPalette);
  }, [preferences.reducedMotion, preferences.density, preferences.colorblindPalette]);

  // Optional alert chime. A short Web Audio blip avoids shipping an asset and
  // is a no-op when the browser blocks audio without a user gesture.
  useEffect(() => {
    if (!preferences.sound || alerts.length <= alertCountRef.current) {
      alertCountRef.current = alerts.length;
      return;
    }
    alertCountRef.current = alerts.length;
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
      oscillator.stop(context.currentTime + 0.09);
    } catch {
      // Autoplay policy or no audio device; the alert count is still visible.
    }
  }, [alerts.length, preferences.sound]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const editing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable === true;
      if (editing) return;
      if (event.key.toLowerCase() === "p") setViewMode("pro");
      if (event.key.toLowerCase() === "w") setViewMode("world");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [setViewMode]);

  return (
    <div className="min-h-screen text-foreground">
      <Topbar onOpenMenu={() => setMobileOpen(true)} />
      {/* Desktop: two floating side pillars. They overlay on hover, so the
          content column only reserves their collapsed width. */}
      <div className="hidden lg:block">
        <Sidebar />
        <ActivityPillar />
      </div>

      {mobileOpen ? (
        <div className="fixed inset-0 z-[60] flex lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 m-3 w-72 overflow-hidden rounded-3xl shadow-2xl">
            <Sidebar variant="drawer" onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      ) : null}

      <div className="flex min-h-screen flex-col px-3 pb-6 pt-[88px] sm:px-4 lg:px-[100px]">
        <ConnectionBanner />
        <main className="mx-auto w-full max-w-[1500px] flex-1 py-2">{children}</main>
        <footer className="mx-auto w-full max-w-[1500px] pt-6 text-xs text-muted-foreground">
          The bus log is the record. Everything here is a view of it, and views can be behind.
          <span className="ml-3 hidden sm:inline">W / P switch view · ⌘K search</span>
        </footer>
      </div>

      <CommandPalette />
    </div>
  );
}
