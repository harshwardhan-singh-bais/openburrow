"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, bus } from "@/lib/api";
import type { BusEvent } from "@/types/openburrow";

export interface EventFeedState {
  events: BusEvent[];
  error: ApiError | null;
  loading: boolean;
  lastUpdated: number | null;
  cursor: number;
  connected: boolean;
  transport: "sse" | "poll" | "demo";
  refresh: () => void;
}

interface FeedState {
  sessionId: string;
  events: BusEvent[];
  error: ApiError | null;
  lastUpdated: number | null;
  connected: boolean;
}

function mergePage(
  current: FeedState,
  sessionId: string,
  page: BusEvent[],
  limit: number,
  connected: boolean,
): FeedState {
  const base =
    current.sessionId === sessionId
      ? current
      : { sessionId, events: [], error: null, lastUpdated: null, connected: false };
  if (page.length === 0) {
    return { ...base, error: null, lastUpdated: Date.now(), connected };
  }
  const seen = new Set(base.events.map((item) => item.seq));
  const fresh = page.filter((item) => !seen.has(item.seq));
  if (fresh.length === 0) {
    return { ...base, error: null, lastUpdated: Date.now(), connected };
  }
  const merged = [...base.events, ...fresh].sort((a, b) => a.seq - b.seq);
  const bounded = merged.length > limit ? merged.slice(merged.length - limit) : merged;
  return {
    sessionId,
    events: bounded,
    error: null,
    lastUpdated: Date.now(),
    connected,
  };
}

/**
 * Incremental session bus feed that resets cleanly when the session changes.
 *
 * The cursor lives in a ref (the next poll needs the previous value without
 * restarting the loop), so the rendered state carries its own `sessionId`.
 * A state belonging to another session is ignored during render rather than
 * cleared in an effect — that avoids a render where session B briefly shows
 * session A's events.
 *
 * Transport: EventSource SSE first (server-relayed `bus.tail`), with the
 * original cursor polling loop kept alive as the fallback. Both paths dedupe by
 * `seq`, so a flapping stream cannot duplicate an event or lose the cursor.
 */
export function useSessionEvents(
  sessionId: string,
  {
    enabled = true,
    demoEvents = null,
    intervalMs = 800,
    limit = 500,
  }: {
    enabled?: boolean;
    demoEvents?: BusEvent[] | null;
    intervalMs?: number;
    limit?: number;
  } = {},
): EventFeedState {
  const [state, setState] = useState<FeedState>({
    sessionId: "",
    events: [],
    error: null,
    lastUpdated: null,
    connected: false,
  });
  const cursorRef = useRef(0);
  const activeSessionRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => {
    setNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!enabled || demoEvents || !sessionId) return;
    let cancelled = false;
    let backoff = 800;

    if (activeSessionRef.current !== sessionId) {
      activeSessionRef.current = sessionId;
      cursorRef.current = 0;
    }

    const schedule = (delay: number) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(tick, delay);
    };

    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) {
        schedule(intervalMs);
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const page = await bus.tail(sessionId, cursorRef.current, limit, controller.signal);
        if (cancelled) return;
        if (page.length > 0) {
          cursorRef.current = page.reduce(
            (max, item) => Math.max(max, item.seq),
            cursorRef.current,
          );
        }
        setState((current) => mergePage(current, sessionId, page, limit, current.connected));
        backoff = 800;
        schedule(intervalMs);
      } catch (cause) {
        if (cancelled) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        const apiError =
          cause instanceof ApiError
            ? cause
            : new ApiError(
                {
                  code: "openburrow.web.bus_failed",
                  message: cause instanceof Error ? cause.message : "the bus poll failed",
                },
                0,
              );
        setState((current) => {
          const base =
            current.sessionId === sessionId
              ? current
              : { sessionId, events: [], error: null, lastUpdated: null, connected: false };
          return { ...base, error: apiError, connected: false };
        });
        if (!apiError.retryable) return;
        const delay = backoff;
        backoff = Math.min(backoff * 2, 15_000);
        schedule(delay);
      }
    };

    const onVisibility = () => {
      if (!document.hidden) schedule(0);
    };
    document.addEventListener("visibilitychange", onVisibility);
    schedule(0);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (timerRef.current) clearTimeout(timerRef.current);
      abortRef.current?.abort();
    };
  }, [sessionId, enabled, demoEvents, intervalMs, limit, nonce]);

  // Live SSE stream. The browser cannot reach the daemon socket directly, so
  // the Next server relays `bus.tail` events; polling above remains the net.
  useEffect(() => {
    if (!enabled || demoEvents || !sessionId) return;
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;
    const since = cursorRef.current;
    const url = `/api/sessions/${encodeURIComponent(sessionId)}/stream?since_seq=${since}`;
    const source = new EventSource(url);
    let active = true;

    const markConnected = (connected: boolean) => {
      if (!active) return;
      setState((current) => {
        if (current.sessionId !== sessionId) {
          return {
            sessionId,
            events: [],
            error: null,
            lastUpdated: null,
            connected,
          };
        }
        return { ...current, connected };
      });
    };

    source.onopen = () => markConnected(true);
    source.onmessage = (message) => {
      if (!active) return;
      try {
        const event = JSON.parse(message.data) as BusEvent;
        if (!event || typeof event.seq !== "number") return;
        if (event.seq > cursorRef.current) cursorRef.current = event.seq;
        setState((current) => mergePage(current, sessionId, [event], limit, true));
      } catch {
        // A malformed frame is skipped; polling will catch up from the cursor.
      }
    };
    const onBridgeError = () => markConnected(false);
    source.addEventListener("bridge-error", onBridgeError);
    source.onerror = () => markConnected(false);

    return () => {
      active = false;
      source.removeEventListener("bridge-error", onBridgeError);
      source.close();
    };
  }, [sessionId, enabled, demoEvents, limit, nonce]);

  if (demoEvents) {
    const cursor = demoEvents.reduce((max, item) => Math.max(max, item.seq), 0);
    return {
      events: demoEvents,
      error: null,
      loading: false,
      lastUpdated: null,
      cursor,
      connected: false,
      transport: "demo",
      refresh,
    };
  }

  const current: FeedState =
    state.sessionId === sessionId
      ? state
      : { sessionId, events: [], error: null, lastUpdated: null, connected: false };
  const cursor = current.events.reduce((max, item) => Math.max(max, item.seq), 0);
  const loading = Boolean(enabled) && current.lastUpdated === null && current.error === null;

  return {
    events: current.events,
    error: current.error,
    loading,
    lastUpdated: current.lastUpdated,
    cursor,
    connected: current.connected,
    transport: current.connected ? "sse" : "poll",
    refresh,
  };
}
