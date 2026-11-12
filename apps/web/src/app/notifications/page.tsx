"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { Bell, BellRing, Send } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { notifications as notificationsApi } from "@/lib/api";

import { usePoll } from "@/lib/use-poll";

export default function NotificationsPage() {
  const { alerts, snapshot, activeSessionId, demo, daemonStatus } = useSession();
  const live = !demo && Boolean(daemonStatus);
  const healthState = usePoll(
    async (signal) => {
      const response = await fetch("/api/daemon/health", { signal, cache: "no-store" });
      if (!response.ok) throw new Error(`health HTTP ${response.status}`);
      return (await response.json()) as Record<string, unknown>;
    },
    { intervalMs: 10_000, enabled: live },
  );
  const notificationConfig = (healthState.data?.notifications as Record<string, unknown> | undefined) ?? {};
  const [permission, setPermission] = useState("unknown");
  const [summary, setSummary] = useState("OpenBurrow dashboard test notification");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lastAlertRef = useRef(0);

  const recent = useMemo(
    () =>
      snapshot.events
        .filter(
          (event) =>
            event.event_type.startsWith("notify.") ||
            event.event_type.startsWith("approval.") ||
            event.event_type.startsWith("governance.") ||
            event.event_type.startsWith("lane.crashed"),
        )
        .slice(-40)
        .reverse(),
    [snapshot.events],
  );

  useEffect(() => {
    if (permission !== "granted" || demo) return;
    if (alerts.length <= lastAlertRef.current) {
      lastAlertRef.current = alerts.length;
      return;
    }
    lastAlertRef.current = alerts.length;
    const newest = alerts[0];
    if (!newest) return;
    try {
      new Notification(`OpenBurrow: ${newest.title}`, { body: newest.detail });
    } catch {
      // Notification constructor can throw when the permission was revoked.
    }
  }, [alerts, permission, demo]);

  const requestPermission = async () => {
    if (typeof Notification === "undefined") {
      setPermission("unsupported");
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
    } catch {
      setPermission("denied");
    }
  };

  const sendTest = async () => {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await notificationsApi.test({
        session: activeSessionId,
        summary: summary.trim(),
      });
      setMessage(
        `Dispatched: ${JSON.stringify(result)}`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SessionPage
      title="Notification Center"
      description="Every alert that needs a human, the recent notify events, and the delivery channels the daemon has configured. Test one channel without waiting for a failure."
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Notification dispatch is disabled.
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BellRing className="size-4" /> Open alerts ({alerts.length})
            </CardTitle>
            <CardDescription>The same items the top strip surfaces, with full detail.</CardDescription>
          </CardHeader>
          <CardContent>
            {alerts.length === 0 ? (
              <p className="text-xs text-muted-foreground">Nothing needs a human right now.</p>
            ) : (
              <ul className="space-y-2">
                {alerts.map((alert) => (
                  <li key={alert.id} className="rounded-lg border border-border p-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="rounded bg-secondary px-1.5 py-0.5 text-xs font-medium">
                        {alert.kind}
                      </span>
                      <span className="font-medium">{alert.title}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{alert.detail}</p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="space-y-8">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Bell className="size-4" /> Browser notifications
              </CardTitle>
              <CardDescription>Local desktop notification when a new alert appears.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              <p>
                Permission: <span className="font-mono">{permission}</span>
              </p>
              <Button size="sm" variant="outline" onClick={() => void requestPermission()}>
                Request permission
              </Button>
              <p className="text-xs text-muted-foreground">
                This uses the browser Notification API; it never sends data off the machine.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Channels</CardTitle>
              <CardDescription>Configured in OPENBURROW_NOTIFY_* settings.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <pre className="max-h-48 overflow-auto rounded bg-secondary p-2 font-mono text-[11.5px]">
                {JSON.stringify(notificationConfig, null, 2)}
              </pre>
              <div className="space-y-1">
                <Label htmlFor="notify-summary">Test summary</Label>
                <Input
                  id="notify-summary"
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                />
              </div>
              <Button size="sm" disabled={demo || busy} onClick={() => void sendTest()}>
                <Send className="size-3.5" /> {busy ? "Sending…" : "Send test notification"}
              </Button>
              {message ? <p className="break-all text-xs text-state-done">{message}</p> : null}
              {error ? <p className="text-xs text-state-failed">{error}</p> : null}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent notification-related events</CardTitle>
          <CardDescription>Approval, governance, crash, and notify events from the bus.</CardDescription>
        </CardHeader>
        <CardContent>
          {recent.length === 0 ? (
            <p className="text-xs text-muted-foreground">No recent notification events.</p>
          ) : (
            <ul className="space-y-1.5">
              {recent.map((event) => (
                <li key={event.seq} className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/45 px-3 py-2 text-xs">
                  <span className="font-mono text-[11.5px] text-muted-foreground">#{event.seq}</span>
                  <span className="font-mono text-xs">{event.event_type}</span>
                  <span className="min-w-0 flex-1 truncate">{event.summary}</span>
                  <span className="text-xs text-muted-foreground"><RelativeTime iso={event.created_at} /></span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
