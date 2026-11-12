"use client";

import Link from "next/link";
import { ArrowRight, Boxes, Brain, GitBranch, Scale, ShieldCheck, Terminal } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const FEATURES = [
  {
    icon: Boxes,
    title: "Burrow World",
    detail: "Watch every lane work in a voxel cottage driven by real bus events, not a scripted animation.",
  },
  {
    icon: GitBranch,
    title: "A2A and ACP",
    detail: "Standard Agent Cards and performatives, with a negotiation theatre that shows every offer and counter.",
  },
  {
    icon: Scale,
    title: "Delegation ledger",
    detail: "Governance flags silent authority creep and refuses over-delegation instead of quietly trimming it.",
  },
  {
    icon: Brain,
    title: "Brain and lessons",
    detail: "Anchored knowledge exports back to AGENTS.md, and stale anchors are visible before they mislead.",
  },
  {
    icon: ShieldCheck,
    title: "Human gates",
    detail: "Approvals, handoffs, recovery, and policy dry-runs share one control plane on your machine.",
  },
  {
    icon: Terminal,
    title: "Terminal-native",
    detail: "Every dashboard action has a burrow CLI equivalent, and the bus log is the durable record.",
  },
];

export default function LandingPage() {
  const { enterDemo, demo, sessionHref } = useSession();

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-border bg-gradient-to-br from-card via-background to-secondary/40 p-6 sm:p-10">
        <p className="text-xs font-medium text-state-working">
          Multi-harness agent collaboration
        </p>
        <h1 className="page-title mt-2 max-w-3xl">
          Agents work in lanes. OpenBurrow makes the collaboration legible.
        </h1>
        <p className="mt-3 max-w-2xl text-sm text-muted-foreground">
          A local control plane for coding agents in separate git worktrees, speaking A2A, negotiating with ACP, and governed by a delegation ledger. The dashboard is a view of the bus log — the log is the record.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button asChild>
            <Link href={sessionHref("/world")}>
              Open World <ArrowRight className="size-4" />
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href={sessionHref("/sessions/new")}>Start a task</Link>
          </Button>
          {!demo ? (
            <Button variant="outline" onClick={enterDemo}>
              Explore the demo
            </Button>
          ) : null}
          <Button asChild variant="ghost">
            <Link href={sessionHref("/setup")}>Setup checklist</Link>
          </Button>
        </div>
      </section>

      <section className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((feature) => {
          const Icon = feature.icon;
          return (
            <Card key={feature.title}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Icon className="size-4" /> {feature.title}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <CardDescription>{feature.detail}</CardDescription>
              </CardContent>
            </Card>
          );
        })}
      </section>

      <section className="block-tile p-5">
        <h2 className="font-display text-xl font-bold tracking-tight">Try it from the terminal</h2>
        <pre className="mt-3 overflow-x-auto rounded bg-secondary p-3 font-mono text-xs">
          {`uv sync
uv run burrow init
uv run burrow daemon start
uv run burrow session start --name demo --lanes "alice:mock,bob:mock"`}
        </pre>
        <p className="mt-2 text-xs text-muted-foreground">
          The demo path needs no daemon, no credentials, and no harness binaries: add ?demo=1 to any route.
        </p>
      </section>
    </div>
  );
}
