"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { useSession } from "@/components/session-provider";
import { sessions as sessionsApi, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

interface Command {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void | Promise<void>;
}

/**
 * Keyboard command palette.
 *
 * Opened with Ctrl/Cmd-K or `/` outside a text field. The actions are real
 * daemon calls or navigations, not mock shortcuts: a command that looks like it
 * stopped lanes and did not is worse than no shortcut at all.
 */
export function CommandPalette() {
  const router = useRouter();
  const {
    activeSessionId,
    sessions,
    selectSession,
    demo,
    enterDemo,
    exitDemo,
    viewMode,
    setViewMode,
    refreshSnapshot,
    sessionHref,
  } = useSession();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable === true;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
        return;
      }
      if (event.key === "/" && !editing) {
        event.preventDefault();
        setOpen(true);
      }
      if (event.key === "Escape") setOpen(false);
    };
    const onOpenEvent = () => setOpen(true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("openburrow:palette", onOpenEvent);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("openburrow:palette", onOpenEvent);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const go = (path: string) => () => {
      router.push(sessionHref(path));
    };
    const base: Command[] = [
      {
        id: "nav-world",
        group: "Go to",
        label: "Burrow World",
        hint: "voxel session view",
        keywords: "world map voxel scene",
        run: go("/world"),
      },
      {
        id: "nav-chat",
        group: "Go to",
        label: "Chat Room",
        hint: "A2A thread",
        keywords: "messages chat bus",
        run: go("/chat"),
      },
      {
        id: "nav-board",
        group: "Go to",
        label: "Board",
        hint: "sessions overview",
        keywords: "home sessions",
        run: go("/"),
      },
      {
        id: "nav-new",
        group: "Go to",
        label: "New task",
        hint: "create a session",
        keywords: "create start session",
        run: go("/sessions/new"),
      },
      {
        id: "nav-plan",
        group: "Go to",
        label: "Plan",
        hint: "steps and dependencies",
        keywords: "steps task graph",
        run: go("/plan"),
      },
      {
        id: "nav-approvals",
        group: "Go to",
        label: "Approvals",
        hint: "human gates",
        keywords: "approval input auth",
        run: go("/approvals"),
      },
      {
        id: "nav-negotiations",
        group: "Go to",
        label: "Negotiations",
        hint: "ACP performatives",
        keywords: "negotiation theatre propose counter",
        run: go("/negotiations"),
      },
      {
        id: "nav-governance",
        group: "Go to",
        label: "Governance",
        hint: "flags, delegations, scorecard",
        keywords: "governance audit policy scorecard",
        run: go("/governance"),
      },
      {
        id: "nav-recovery",
        group: "Go to",
        label: "Recovery Center",
        hint: "orphans and dead letters",
        keywords: "recovery crash checkpoint",
        run: go("/recovery"),
      },
      {
        id: "nav-changes",
        group: "Go to",
        label: "Changes",
        hint: "claims and review",
        keywords: "files diff git review",
        run: go("/changes"),
      },
      {
        id: "nav-harnesses",
        group: "Go to",
        label: "Harness Hub",
        hint: "adapters and setup",
        keywords: "adapters harness install",
        run: go("/harnesses"),
      },
      {
        id: "nav-reels",
        group: "Go to",
        label: "Reels",
        hint: "replay and share",
        keywords: "replay export share",
        run: go("/reels"),
      },
      {
        id: "nav-system",
        group: "Go to",
        label: "System",
        hint: "daemon, database, relay",
        keywords: "system health relay",
        run: go("/system"),
      },
    ];

    const sessionCommands: Command[] = [
      ...(demo
        ? [
            {
              id: "demo-exit",
              group: "Session",
              label: "Exit demo mode",
              hint: "return to the live daemon",
              keywords: "demo live real",
              run: exitDemo,
            },
          ]
        : [
            {
              id: "demo-enter",
              group: "Session",
              label: "Enter demo mode",
              hint: "deterministic sample session",
              keywords: "demo sample fixture",
              run: enterDemo,
            },
          ]),
      ...sessions.map((session) => ({
        id: `session-${session.id}`,
        group: "Switch session",
        label: session.name,
        hint: `${session.status} · ${session.branch}`,
        keywords: `${session.id} ${session.tags.join(" ")}`,
        run: () => {
          selectSession(session.id);
          router.push(`/world?session=${encodeURIComponent(session.id)}`);
        },
      })),
    ];

    const actions: Command[] = [
      {
        id: "action-refresh",
        group: "Actions",
        label: "Refresh live data",
        hint: "poll every endpoint now",
        keywords: "reload refresh",
        run: () => {
          refreshSnapshot();
          setStatus("Refreshed.");
        },
      },
      {
        id: "action-view",
        group: "Actions",
        label: viewMode === "world" ? "Switch to Pro view" : "Switch to World view",
        hint: "world view is always one keypress away",
        keywords: "world pro mode toggle",
        run: () => setViewMode(viewMode === "world" ? "pro" : "world"),
      },
      {
        id: "action-stop",
        group: "Danger",
        label: demo ? "Stop all lanes (demo)" : "Stop all lanes",
        hint: demo ? "demo session is read-only" : "keeps worktrees and logs",
        keywords: "panic stop halt emergency",
        run: async () => {
          if (demo || !activeSessionId) {
            setStatus("Demo mode is read-only.");
            return;
          }
          try {
            const result = await sessionsApi.stopAll(activeSessionId);
            setStatus(
              `Stopped ${result.stopped.length}/${result.total} lanes${
                result.failed.length ? ` (${result.failed.length} failed)` : ""
              }.`,
            );
          } catch (cause) {
            setStatus(cause instanceof ApiError ? cause.label : "Stop failed.");
          }
        },
      },
    ];

    const total = [...base, ...sessionCommands, ...actions];
    if (!demo) return total;
    return total.map((command) =>
      command.id === "action-refresh" ||
      command.id === "action-view" ||
      command.id.startsWith("nav-") ||
      command.id.startsWith("demo")
        ? command
        : {
            ...command,
            run: () => {
              setStatus("Demo mode is read-only.");
            },
          },
    );
  }, [
    activeSessionId,
    demo,
    enterDemo,
    exitDemo,
    refreshSnapshot,
    router,
    selectSession,
    sessionHref,
    sessions,
    setViewMode,
    viewMode,
  ]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((command) =>
      `${command.label} ${command.group} ${command.hint ?? ""} ${command.keywords ?? ""}`
        .toLowerCase()
        .includes(needle),
    );
  }, [commands, query]);

  const execute = async (command: Command | undefined) => {
    if (!command) return;
    setStatus(null);
    await command.run();
    if (command.id.startsWith("action-status")) return;
    setOpen(false);
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]">
      <button
        type="button"
        aria-label="Close command palette"
        className="absolute inset-0 bg-black/50 backdrop-blur-[2px]"
        onClick={() => setOpen(false)}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="relative w-full max-w-xl overflow-hidden block-tile shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <span className="font-mono text-xs text-muted-foreground">⌘K</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => Math.min(index + 1, filtered.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                void execute(filtered[activeIndex]);
              }
            }}
            placeholder="Jump to a page, switch session, run an action…"
            className="h-8 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div className="max-h-[55vh] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              No command matches “{query}”.
            </p>
          ) : (
            filtered.map((command, index) => (
              <button
                key={command.id}
                type="button"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => void execute(command)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm",
                  index === activeIndex ? "bg-secondary text-secondary-foreground" : "hover:bg-secondary/50",
                )}
              >
                <span className="min-w-24 text-xs font-medium text-muted-foreground">
                  {command.group}
                </span>
                <span className="flex-1 truncate">{command.label}</span>
                {command.hint ? (
                  <span className="hidden truncate text-xs text-muted-foreground sm:block">
                    {command.hint}
                  </span>
                ) : null}
              </button>
            ))
          )}
        </div>
        {status ? (
          <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{status}</div>
        ) : null}
      </div>
    </div>
  );
}
