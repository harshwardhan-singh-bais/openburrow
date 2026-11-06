"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  Boxes,
  ChevronDown,
  Menu,
  MonitorCog,
  Search,
  Wifi,
  WifiOff,
} from "lucide-react";

import { BurrowMark } from "@/components/burrow-mark";
import { PanicControls } from "@/components/panic-controls";
import { RepoPicker } from "@/components/repo-picker";
import { useSession } from "@/components/session-provider";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";

export function Topbar({ onOpenMenu }: { onOpenMenu: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    sessions,
    activeSessionId,
    snapshot,
    alerts,
    demo,
    enterDemo,
    exitDemo,
    viewMode,
    setViewMode,
    daemonStatus,
    daemonError,
    sessionHref,
    selectSession,
  } = useSession();

  const sessionsForPicker = demo
    ? [{ id: snapshot.session?.id ?? "demo", name: snapshot.session?.name ?? "Demo session" }]
    : sessions;

  const onPickSession = (value: string) => {
    selectSession(value);
    router.push(sessionHref(pathname, value));
  };

  const openPalette = () => {
    window.dispatchEvent(new CustomEvent("openburrow:palette"));
  };

  const daemonDown = Boolean(daemonError) && !daemonStatus;

  return (
    // The header pillar: a capsule floating over the page, not a bar glued to
    // the top edge. It stays fixed so it reads as the same object on every page.
    <header className="pillar header-pillar fixed inset-x-4 top-4 z-50 flex h-14 items-center gap-2 pl-2 pr-2 sm:pl-3">
      <button
        type="button"
        aria-label="Open navigation"
        onClick={onOpenMenu}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-full hover:bg-muted lg:hidden"
      >
        <Menu className="size-5" />
      </button>

      <Link
        href={sessionHref("/world")}
        className="flex shrink-0 items-center gap-2 rounded-full pr-2"
        aria-label="OpenBurrow home"
      >
        <BurrowMark className="size-8" />
        <span className="hidden text-[15px] font-semibold tracking-tight sm:inline">OpenBurrow</span>
      </Link>

      <span aria-hidden className="mx-1 hidden h-6 w-px bg-border md:block" />

      <RepoPicker />

      <div className="relative min-w-0">
        <label htmlFor="session-picker" className="sr-only">
          Session
        </label>
        <select
          id="session-picker"
          value={activeSessionId}
          onChange={(event) => onPickSession(event.target.value)}
          disabled={demo || sessionsForPicker.length === 0}
          className="h-9 max-w-[9rem] appearance-none truncate rounded-full border border-input bg-card pl-3 pr-8 text-sm font-medium outline-none focus:ring-2 focus:ring-ring disabled:opacity-90 sm:max-w-[16rem]"
        >
          {sessionsForPicker.length === 0 ? <option value="">No sessions</option> : null}
          {sessionsForPicker.map((session) => (
            <option key={session.id} value={session.id}>
              {session.name}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      </div>
      {demo ? (
        <span className="hidden rounded-full bg-governance/10 px-2.5 py-1 text-xs font-medium text-governance sm:inline">
          Demo
        </span>
      ) : snapshot.session?.branch ? (
        <span className="hidden max-w-[14rem] truncate font-mono text-xs text-muted-foreground xl:inline">
          {snapshot.session.branch}
        </span>
      ) : null}

      <button
        type="button"
        onClick={openPalette}
        className="mx-auto hidden h-9 w-full max-w-sm items-center gap-2 rounded-full bg-muted px-3.5 text-sm text-muted-foreground hover:text-foreground md:flex"
        title="Search and commands (Ctrl/Cmd-K or /)"
      >
        <Search className="size-4" />
        <span>Search or run a command</span>
        <kbd className="ml-auto rounded-xl bg-muted/45 px-1.5 font-mono text-[11.5px]">⌘K</kbd>
      </button>

      <div className="ml-auto flex items-center gap-1.5 md:ml-0">
        <div
          role="group"
          aria-label="View mode"
          className="hidden items-center rounded-full bg-muted p-0.5 text-xs font-medium md:flex"
        >
          {(
            [
              { id: "world", label: "World", icon: Boxes },
              { id: "pro", label: "Pro", icon: MonitorCog },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setViewMode(mode.id)}
              aria-pressed={viewMode === mode.id}
              title={`${mode.label} view (${mode.id === "world" ? "W" : "P"})`}
              className={cn(
                "flex items-center gap-1 rounded-full px-2.5 py-1.5",
                viewMode === mode.id
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <mode.icon className="size-3.5" />
              {mode.label}
            </button>
          ))}
        </div>

        <Link
          href={sessionHref("/notifications")}
          aria-label={`${alerts.length} alerts`}
          title={alerts.length > 0 ? alerts.map((alert) => `${alert.kind}: ${alert.detail}`).join("\n") : "Nothing needs attention"}
          className="relative inline-flex size-9 items-center justify-center rounded-full hover:bg-muted lg:hidden"
        >
          <Bell className="size-4" />
          {alerts.length > 0 ? (
            <span className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-destructive px-1 text-center text-[11.5px] font-semibold leading-4 text-white">
              {alerts.length > 9 ? "9+" : alerts.length}
            </span>
          ) : null}
        </Link>

        <PanicControls />

        {demo ? (
          <button
            type="button"
            onClick={exitDemo}
            className="hidden h-9 rounded-full px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground sm:block"
          >
            Exit demo
          </button>
        ) : daemonDown ? (
          <button
            type="button"
            onClick={enterDemo}
            className="hidden h-9 rounded-full bg-governance/10 px-3 text-sm font-medium text-governance hover:bg-governance/15 sm:block"
            title={daemonError?.label}
          >
            Try demo
          </button>
        ) : null}

        {!demo ? (
          <Link
            href={sessionHref("/system")}
            className="hidden size-9 items-center justify-center rounded-full hover:bg-muted sm:flex"
            aria-label={daemonDown ? "Daemon offline" : "Daemon connected"}
            title={
              daemonDown
                ? daemonError?.label
                : daemonStatus
                  ? `daemon ${daemonStatus.version} · pid ${daemonStatus.pid}`
                  : "connecting to the daemon"
            }
          >
            {daemonDown ? (
              <WifiOff className="size-4 text-state-failed" />
            ) : (
              <Wifi className="size-4 text-state-done" />
            )}
          </Link>
        ) : null}

        <div className="hidden sm:block">
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
