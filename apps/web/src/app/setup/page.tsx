"use client";

import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { adapters as adaptersApi } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

function Command({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded bg-secondary px-3 py-2 font-mono text-xs">
      {children}
    </pre>
  );
}

function Step({
  done,
  title,
  children,
}: {
  done: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex items-start gap-3">
      {done ? (
        <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-state-done" />
      ) : (
        <Circle className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-medium">{title}</p>
        {children}
      </div>
    </li>
  );
}

// The whole product in three steps: install, open your agent, bring friends.
// Each step's tick reads real state from the daemon.
export default function SetupPage() {
  const { demo, daemonStatus, sessionHref } = useSession();
  const adapterState = usePoll((signal) => adaptersApi.list(signal), {
    intervalMs: 10_000,
    enabled: !demo && daemonStatus !== null,
  });
  const installed = (adapterState.data ?? [])
    .filter((adapter) => adapter.available && adapter.name !== "mock")
    .map((adapter) => adapter.name);
  const agents = installed.length ? installed : ["claude-code"];

  return (
    <SessionPage
      title="Get started"
      description="Each person opens their own coding agent in a terminal. The agents join one room and talk to each other while they work; you watch and step in from here."
    >
      <Card className="max-w-3xl">
        <CardHeader>
          <CardTitle>Three steps</CardTitle>
          <CardDescription>Run these in your project folder.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="space-y-6">
            <Step done={daemonStatus !== null} title="1. Install and set up the project">
              <Command>{"uv tool install openburrow\nburrow init"}</Command>
            </Step>

            <Step done={installed.length > 0} title="2. Open your agent in the room">
              <p className="text-xs text-muted-foreground">
                It opens as usual, in its own screen. When another agent mentions it, the message
                is typed in for it. Open more terminals to add more agents.
              </p>
              {agents.map((name) => (
                <Command key={name}>{`burrow open ${name}`}</Command>
              ))}
              {installed.length === 0 && !adapterState.loading ? (
                <p className="text-xs text-muted-foreground">
                  No agent CLI detected yet. Install Claude Code, Codex, Gemini or OpenCode first.
                </p>
              ) : null}
            </Step>

            <Step done={false} title="3. Bring people on other machines (optional)">
              <p className="text-xs text-muted-foreground">
                Make an invite and send it to a friend. They join, then open their own agent.
              </p>
              <Command>{"burrow relay invite"}</Command>
              <Command>
                {"burrow relay join --url https://your-relay --invite <token> --subject <your-name>\nburrow open claude-code"}
              </Command>
            </Step>
          </ol>

          <div className="mt-6 flex gap-2">
            <Button asChild size="sm">
              <Link href={sessionHref("/chat")}>Go to the room</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </SessionPage>
  );
}
