"use client";

import { createContext, useCallback, useContext, useEffect, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import {
  daemon,
  sessions,
  tasks,
  type ApiError,
  type ClaimView,
  type DaemonStatus,
} from "@/lib/api";
import { DEMO_SESSION_ID, demoSnapshot, type DemoSnapshot } from "@/lib/demo-session";
import { alertFromEvent, type AlertItem } from "@/lib/event-contract";
import { useLocalStorage } from "@/lib/local-storage";
import { usePreferences } from "@/lib/preferences";
import { useSessionEvents } from "@/lib/use-session-data";
import { usePoll } from "@/lib/use-poll";
import type { A2ATask, Approval, BusEvent, Lane, Session } from "@/types/openburrow";

export type ViewMode = "world" | "pro";

export interface SessionSnapshot {
  session: Session | null;
  lanes: Lane[];
  tasks: A2ATask[];
  approvals: Approval[];
  events: BusEvent[];
  claims: ClaimView[];
  loading: boolean;
  refreshing: boolean;
  error: ApiError | null;
  lastUpdated: number | null;
  streamConnected: boolean;
  streamTransport: "sse" | "poll" | "demo";
  demo: boolean;
}

interface SessionContextValue {
  sessions: Session[];
  activeSessionId: string;
  activeSession: Session | null;
  selectSession: (sessionId: string) => void;
  demo: boolean;
  enterDemo: () => void;
  exitDemo: () => void;
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  daemonStatus: DaemonStatus | null;
  daemonError: ApiError | null;
  daemonLoading: boolean;
  refreshDaemon: () => void;
  snapshot: SessionSnapshot;
  alerts: AlertItem[];
  refreshSnapshot: () => void;
  sessionHref: (pathname: string, sessionId?: string) => string;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * `session.list` returns the daemon's compact summary, not the full Session
 * model (`summary()` in Python). Normalising here means every consumer sees the
 * shape the TypeScript type promises instead of crashing on an absent tag list.
 */
function normalizeSession(raw: Session): Session {
  const partial = raw as Partial<Session>;
  return {
    id: raw.id,
    name: raw.name,
    status: raw.status,
    branch: partial.branch ?? "",
    base_branch: partial.base_branch ?? partial.branch ?? "main",
    description: partial.description ?? "",
    owner: partial.owner ?? "",
    tags: Array.isArray(partial.tags) ? partial.tags : [],
    created_at: partial.created_at ?? "",
    closed_at: partial.closed_at ?? null,
  };
}

function sessionIdFromPath(pathname: string): string {
  const match = /^\/sessions\/([^/]+)/.exec(pathname);
  if (!match) return "";
  const raw = match[1] ?? "";
  // `/sessions/new` is the "new task" page, not a session called "new".
  if (raw === "new") return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();

  const [storedSession, setStoredSession] = useLocalStorage("openburrow.session");
  const [storedView, setStoredView] = useLocalStorage("openburrow.view");
  const { preferences } = usePreferences();

  const demo = searchParams.get("demo") === "1";
  const fixture: DemoSnapshot = useMemo(() => demoSnapshot(), []);
  const daemonState = usePoll((signal) => daemon.status(signal), {
    intervalMs: 4000,
    enabled: !demo,
  });
  const daemonStatus = daemonState.data;
  const daemonError = daemonState.error;

  const sessionListState = usePoll((signal) => sessions.list(true, signal), {
    intervalMs: 3000,
    enabled: !demo && daemonStatus !== null,
  });
  const sessionList = useMemo(
    () => (sessionListState.data ?? []).map(normalizeSession),
    [sessionListState.data],
  );

  const querySession = searchParams.get("session") ?? "";
  const routeSession = sessionIdFromPath(pathname);
  // A remembered session is only a default: it may belong to another repo (the
  // repo picker switched) or have been deleted. Once the list has loaded, a
  // stale one falls through to the newest session instead of a "not found" page.
  const storedIsLive =
    !sessionListState.data || sessionList.some((session) => session.id === storedSession);
  const requestedSession = demo
    ? DEMO_SESSION_ID
    : routeSession ||
      querySession ||
      (storedIsLive ? storedSession : "") ||
      sessionList[0]?.id ||
      "";

  // Keep the stored choice in step with an explicit URL. Writing through the
  // external store (not setState) avoids a second render and lets other tabs
  // follow the same session.
  useEffect(() => {
    if (!demo && requestedSession && requestedSession !== storedSession) {
      setStoredSession(requestedSession);
    }
  }, [demo, requestedSession, storedSession, setStoredSession]);

  const selectSession = useCallback(
    (sessionId: string) => {
      if (!sessionId) return;
      setStoredSession(sessionId);
      const params = new URLSearchParams(searchParams.toString());
      params.set("session", sessionId);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams, setStoredSession],
  );

  const sessionHref = useCallback(
    (target: string, sessionId?: string) => {
      const params = new URLSearchParams();
      if (demo) params.set("demo", "1");
      const id = sessionId ?? (demo ? DEMO_SESSION_ID : requestedSession);
      if (id) params.set("session", id);
      const query = params.toString();
      return query ? `${target}?${query}` : target;
    },
    [demo, requestedSession],
  );

  const enterDemo = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("demo", "1");
    router.push(`${pathname}?${params.toString()}`, { scroll: false });
  }, [pathname, router, searchParams]);

  const exitDemo = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("demo");
    params.delete("session");
    const query = params.toString();
    router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const viewMode: ViewMode =
    storedView === "pro" || storedView === "world" ? storedView : preferences.defaultView;
  const setViewMode = useCallback(
    (mode: ViewMode) => {
      setStoredView(mode);
    },
    [setStoredView],
  );

  const live = !demo && Boolean(requestedSession);
  const showState = usePoll((signal) => sessions.show(requestedSession, signal), {
    intervalMs: 1500,
    enabled: live,
  });
  const taskState = usePoll((signal) => tasks.list(requestedSession, false, signal), {
    intervalMs: 1500,
    enabled: live,
  });
  const approvalState = usePoll((signal) => sessions.approvals(requestedSession, signal), {
    intervalMs: 1500,
    enabled: live,
  });
  const claimState = usePoll((signal) => sessions.claims(requestedSession, signal), {
    intervalMs: 2000,
    enabled: live,
  });
  const liveFeed = useSessionEvents(requestedSession, {
    enabled: live,
    demoEvents: demo ? fixture.events : null,
    intervalMs: 800,
  });

  const refreshSnapshot = useCallback(() => {
    showState.refresh();
    taskState.refresh();
    approvalState.refresh();
    claimState.refresh();
    liveFeed.refresh();
  }, [showState, taskState, approvalState, claimState, liveFeed]);

  const liveSnapshot: SessionSnapshot = useMemo(
    () => ({
      session: showState.data?.session ?? null,
      lanes: showState.data?.running_lanes ?? [],
      tasks: taskState.data ?? [],
      approvals: approvalState.data ?? [],
      events: liveFeed.events,
      claims: claimState.data ?? [],
      loading: live && showState.loading && !showState.data,
      refreshing: showState.refreshing || liveFeed.loading,
      error: showState.error ?? taskState.error ?? approvalState.error ?? liveFeed.error,
      lastUpdated: showState.lastUpdated ?? liveFeed.lastUpdated,
      streamConnected: liveFeed.connected,
      streamTransport: liveFeed.transport,
      demo: false,
    }),
    [
      live,
      showState.data,
      showState.loading,
      showState.refreshing,
      showState.error,
      showState.lastUpdated,
      taskState.data,
      taskState.error,
      approvalState.data,
      approvalState.error,
      liveFeed.events,
      liveFeed.error,
      liveFeed.loading,
      liveFeed.lastUpdated,
      liveFeed.connected,
      liveFeed.transport,
      claimState.data,
    ],
  );

  const demoLiveSnapshot: SessionSnapshot = useMemo(
    () => ({
      session: fixture.session,
      lanes: fixture.lanes,
      tasks: fixture.tasks,
      approvals: fixture.approvals,
      events: fixture.events,
      claims: fixture.claims,
      loading: false,
      refreshing: false,
      error: null,
      lastUpdated: null,
      streamConnected: false,
      streamTransport: "demo",
      demo: true,
    }),
    [fixture],
  );

  const snapshot = demo ? demoLiveSnapshot : liveSnapshot;
  const activeSession = snapshot.session ?? sessionList.find((item) => item.id === requestedSession) ?? null;

  const alerts = useMemo(() => {
    const items: AlertItem[] = [];
    const latestByKey = new Map<string, AlertItem>();
    for (const event of snapshot.events) {
      const alert = alertFromEvent(event, requestedSession);
      if (alert) latestByKey.set(`${alert.kind}:${alert.title}`, alert);
    }
    for (const alert of latestByKey.values()) items.push(alert);
    for (const task of snapshot.tasks) {
      if (task.state !== "input_required" && task.state !== "auth_required") continue;
      const key = `task:${task.id}`;
      if ([...latestByKey.values()].some((alert) => alert.kind === "task" && alert.detail.includes(task.id))) {
        continue;
      }
      items.push({
        id: key,
        kind: "task",
        title: task.state === "auth_required" ? "task needs authorization" : "task needs input",
        detail: task.blocking_reason || task.title || task.description || task.id,
        href: sessionHref("/approvals"),
        seq: Number.MAX_SAFE_INTEGER - 1,
        laneId: task.lane_id ?? task.assignee_lane ?? null,
      });
    }
    for (const approval of snapshot.approvals) {
      if (approval.status !== "pending") continue;
      const key = `approval:${approval.id}`;
      if (
        [...latestByKey.values()].some(
          (alert) => alert.kind === "approval" && alert.detail.includes(approval.id),
        )
      ) {
        continue;
      }
      items.push({
        id: key,
        kind: "approval",
        title: "approval waiting",
        detail: `${approval.action} (${approval.risk_tier ?? "unknown"} risk)`,
        href: sessionHref("/approvals"),
        seq: Number.MAX_SAFE_INTEGER,
        laneId: approval.lane_id ?? null,
      });
    }
    return items.sort((a, b) => b.seq - a.seq).slice(0, 8);
  }, [snapshot.events, snapshot.tasks, snapshot.approvals, requestedSession, sessionHref]);

  const value: SessionContextValue = {
    sessions: sessionList,
    activeSessionId: requestedSession,
    activeSession,
    selectSession,
    demo,
    enterDemo,
    exitDemo,
    viewMode,
    setViewMode,
    daemonStatus,
    daemonError,
    daemonLoading: daemonState.loading,
    refreshDaemon: daemonState.refresh,
    snapshot,
    alerts,
    refreshSnapshot,
    sessionHref,
  };

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error("useSession must be used inside SessionProvider");
  return context;
}
