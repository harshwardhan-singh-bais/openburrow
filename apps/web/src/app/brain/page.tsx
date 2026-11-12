"use client";

import { useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { BookOpen, FileCode2, Import, Plus, RefreshCw } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { HarnessBadge } from "@/components/harness-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, LoadingState } from "@/components/ui/states";
import {
  ApiError,
  sessions as sessionsApi,
  type BrainEntry,
  type LessonEntry,
} from "@/lib/api";

import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";

const DEMO_BRAIN: BrainEntry[] = [
  {
    id: "brain_demo_1",
    entry_type: "convention",
    title: "Persist before you publish",
    body: "Append to the bus log before fan-out so a crash never leaves a subscriber acting on an event the log lacks.",
    anchor_path: "packages/openburrow-daemon/src/openburrow/daemon/bus.py",
    anchor_symbol: "EventBus.emit",
    source_lane: "claude-1",
    source_harness: "claude-code",
    promoted_by: "human",
    confidence: 0.94,
    status: "active",
    tags: ["bus", "durability"],
    updated_at: new Date(Date.now() - 90_000).toISOString(),
  },
  {
    id: "brain_demo_2",
    entry_type: "gotcha",
    title: "uuids are not order keys",
    body: "Use integer seq for ordering; ULIDs sort at millisecond granularity and collide inside one burst.",
    anchor_path: "packages/openburrow-core/src/openburrow/core/models/bus.py",
    source_lane: "codex-1",
    source_harness: "codex",
    promoted_by: "lane:codex-1",
    confidence: 0.88,
    status: "active",
    tags: ["ordering"],
    stale: true,
    updated_at: new Date(Date.now() - 600_000).toISOString(),
  },
  {
    id: "brain_demo_3",
    entry_type: "architecture",
    title: "Claims are advisory",
    body: "Claims coordinate intent; they never lock files. Hard locks deadlock on crash.",
    anchor_path: "docs/architecture/claims.md",
    source_lane: "claude-1",
    source_harness: "claude-code",
    promoted_by: "human",
    confidence: 0.91,
    status: "active",
    tags: ["claims"],
    updated_at: new Date(Date.now() - 300_000).toISOString(),
  },
];

const DEMO_LESSONS: LessonEntry[] = [
  {
    id: "lesson_demo_1",
    scope: "session",
    title: "Run the smoke test before a full suite",
    trigger: "A change touches the daemon bus or IPC layer",
    remedy: "Run scripts/smoke_test.py first; it catches broken wiring in seconds.",
    source_lane: "claude-1",
    source_harness: "claude-code",
    promoted_by: "lane:claude-1",
    status: "active",
    created_at: new Date(Date.now() - 240_000).toISOString(),
  },
  {
    id: "lesson_demo_2",
    scope: "org",
    title: "Quote globs in claim resources",
    trigger: "Shell expansion turned a claim glob into a list of paths",
    remedy: "Quote glob resources so the matcher sees the pattern, not pre-expanded files.",
    source_lane: "codex-1",
    source_harness: "codex",
    promoted_by: "human",
    status: "active",
    created_at: new Date(Date.now() - 880_000).toISOString(),
  },
];

function BrainCard({
  entry,
  demo,
  onRetire,
}: {
  entry: BrainEntry;
  demo: boolean;
  onRetire: (id: string) => void;
}) {
  return (
    <li
      className={cn(
        "block-tile p-6",
        entry.stale ? "border-state-blocked/50" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{entry.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{entry.body}</p>
        </div>
        <div className="flex items-center gap-1.5">
          {entry.stale ? (
            <span className="rounded border border-state-blocked/50 bg-state-blocked/10 px-1.5 py-0.5 font-mono text-[11.5px] text-state-blocked">
              stale anchor
            </span>
          ) : null}
          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
            {entry.entry_type ?? "note"}
          </span>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {entry.anchor_path ? (
          <span className="inline-flex items-center gap-1 font-mono">
            <FileCode2 className="size-3" />
            {entry.anchor_path}
            {entry.anchor_symbol ? ` :: ${entry.anchor_symbol}` : ""}
          </span>
        ) : null}
        {entry.source_harness ? (
          <span className="inline-flex items-center gap-1">
            <HarnessBadge harness={entry.source_harness} showLabel={false} />
            {entry.source_lane || entry.promoted_by || "unknown"}
          </span>
        ) : null}
        {entry.updated_at ? <span><RelativeTime iso={entry.updated_at} /></span> : null}
        {typeof entry.confidence === "number" ? (
          <span className="font-mono">conf {Math.round(entry.confidence * 100)}%</span>
        ) : null}
        {(entry.tags ?? []).map((tag) => (
          <span key={tag} className="rounded border border-border px-1.5 py-0.5 font-mono text-[11.5px]">
            {tag}
          </span>
        ))}
      </div>
      {!demo ? (
        <div className="mt-2">
          <Button variant="ghost" size="sm" onClick={() => onRetire(entry.id)}>
            Retire
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export default function BrainPage() {
  const { activeSessionId, demo, refreshSnapshot } = useSession();
  const [tab, setTab] = useState("brain");
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [anchor, setAnchor] = useState("");
  const [entryType, setEntryType] = useState("convention");
  const [lessonTitle, setLessonTitle] = useState("");
  const [lessonRemedy, setLessonRemedy] = useState("");
  const [lessonTrigger, setLessonTrigger] = useState("");
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<ApiError | null>(null);

  const live = !demo && Boolean(activeSessionId);
  const brainState = usePoll(
    (signal) => sessionsApi.brain(activeSessionId, query, signal),
    { intervalMs: 3000, enabled: live },
  );
  const lessonState = usePoll(
    (signal) => sessionsApi.lessons(activeSessionId, query, "", signal),
    { intervalMs: 3000, enabled: live },
  );
  const diffState = usePoll((signal) => sessionsApi.brainDiff(activeSessionId, signal), {
    intervalMs: 8000,
    enabled: live,
  });
  const docState = usePoll((signal) => sessionsApi.brainDoc(activeSessionId, signal), {
    intervalMs: 10_000,
    enabled: live,
  });

  const brain = demo ? DEMO_BRAIN : (brainState.data ?? []);
  const lessons = demo ? DEMO_LESSONS : (lessonState.data ?? []);
  const loading = live && (brainState.loading || lessonState.loading) && brain.length === 0;

  const run = async (key: string, action: () => Promise<unknown>, okMessage: string) => {
    setBusy(key);
    setError(null);
    setMessage("");
    try {
      await action();
      setMessage(okMessage);
      brainState.refresh();
      lessonState.refresh();
      diffState.refresh();
      refreshSnapshot();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause
          : new ApiError({ code: "openburrow.web.action_failed", message: String(cause) }, 0),
      );
    } finally {
      setBusy(null);
    }
  };

  const addEntry = async () => {
    if (!title.trim()) {
      setError(
        new ApiError({ code: "openburrow.web.missing_field", message: "Title is required." }, 400),
      );
      return;
    }
    setPending(true);
    try {
      await run(
        "add-brain",
        () =>
          sessionsApi.addBrain(activeSessionId, {
            title: title.trim(),
            body: body.trim(),
            entry_type: entryType,
            anchor_path: anchor.trim(),
          }),
        "Brain entry promoted to the session knowledge base.",
      );
      setTitle("");
      setBody("");
      setAnchor("");
    } finally {
      setPending(false);
    }
  };

  const addLesson = async () => {
    if (!lessonTitle.trim()) return;
    await run(
      "add-lesson",
      () =>
        sessionsApi.promoteLesson(activeSessionId, {
          title: lessonTitle.trim(),
          trigger: lessonTrigger.trim(),
          remedy: lessonRemedy.trim(),
          scope: "session",
        }),
      "Lesson promoted.",
    );
    setLessonTitle("");
    setLessonTrigger("");
    setLessonRemedy("");
  };

  const importAgents = async () =>
    run(
      "import",
      () => sessionsApi.importAgentsMd(activeSessionId),
      "Imported bullet points from AGENTS.md.",
    );

  const retireBrain = (id: string) =>
    run("retire-brain", () => sessionsApi.retireBrain(id), "Brain entry retired.");

  const retireLesson = (id: string) =>
    run("retire-lesson", () => sessionsApi.retireLesson(id), "Lesson retired.");

  return (
    <SessionPage
      title="Brain and Lessons"
      description="Anchored knowledge for this session: conventions, gotchas, and lessons promoted from real events. Anchors are checked against the working tree, so stale knowledge is visible."
      actions={
        <Button
          variant="outline"
          size="sm"
          disabled={demo || busy !== null}
          onClick={() => {
            brainState.refresh();
            lessonState.refresh();
            diffState.refresh();
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Mutating actions are disabled.
        </div>
      ) : null}
      {message ? (
        <div className="rounded-lg border border-state-done/40 bg-state-done/10 px-3 py-2 text-xs text-state-done">
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-state-failed/40 bg-state-failed/10 px-3 py-2 text-xs text-state-failed">
          {error.code}: {error.message}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter entries and lessons…"
          className="max-w-xs"
          aria-label="Filter knowledge"
        />
        <Button
          variant="outline"
          size="sm"
          disabled={demo || busy !== null}
          onClick={() => void importAgents()}
        >
          <Import className="size-3.5" /> Import AGENTS.md
        </Button>
        {diffState.data ? (
          <span className="font-mono text-xs text-muted-foreground">
            diff: {diffState.data.added?.length ?? 0} added · {diffState.data.stale?.length ?? 0} stale
          </span>
        ) : null}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="brain">Brain ({brain.length})</TabsTrigger>
          <TabsTrigger value="lessons">Lessons ({lessons.length})</TabsTrigger>
          <TabsTrigger value="doc">AGENTS.md export</TabsTrigger>
        </TabsList>

        <TabsContent value="brain">
          {loading ? (
            <LoadingState label="Loading Brain entries…" />
          ) : brain.length === 0 ? (
            <EmptyState
              title="No Brain entries yet"
              description="Promote a convention from the Chat or add one here, or import an existing AGENTS.md."
            />
          ) : (
            <ul className="space-y-2">
              {brain.map((entry) => (
                <BrainCard key={entry.id} entry={entry} demo={demo} onRetire={(id) => void retireBrain(id)} />
              ))}
            </ul>
          )}

          {!demo ? (
            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Plus className="size-4" /> Add Brain entry
                </CardTitle>
                <CardDescription>Anchored facts are only useful when they name where they came from.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="brain-title">Title</Label>
                    <Input
                      id="brain-title"
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder="Persist before you publish"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="brain-type">Type</Label>
                    <Input
                      id="brain-type"
                      value={entryType}
                      onChange={(event) => setEntryType(event.target.value)}
                      placeholder="convention"
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="brain-anchor">Anchor path</Label>
                    <Input
                      id="brain-anchor"
                      value={anchor}
                      onChange={(event) => setAnchor(event.target.value)}
                      placeholder="packages/openburrow-daemon/src/openburrow/daemon/bus.py"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="brain-body">Body</Label>
                    <Textarea
                      id="brain-body"
                      value={body}
                      onChange={(event) => setBody(event.target.value)}
                      placeholder="Why this convention exists and what it prevents."
                    />
                  </div>
                </div>
                <Button disabled={pending || busy !== null} onClick={() => void addEntry()}>
                  {pending ? "Adding…" : "Add to Brain"}
                </Button>
              </CardContent>
            </Card>
          ) : null}
        </TabsContent>

        <TabsContent value="lessons">
          {lessons.length === 0 ? (
            <EmptyState
              title="No lessons recorded"
              description="Lessons appear when a lane promotes a mistake or a human writes one down."
            />
          ) : (
            <ul className="space-y-2">
              {lessons.map((lesson) => (
                <li key={lesson.id} className="block-tile p-6">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">{lesson.title}</p>
                      {lesson.trigger ? (
                        <p className="mt-1 text-xs text-muted-foreground">when: {lesson.trigger}</p>
                      ) : null}
                      {lesson.remedy ? (
                        <p className="mt-0.5 text-xs">do: {lesson.remedy}</p>
                      ) : lesson.body ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">{lesson.body}</p>
                      ) : null}
                    </div>
                    <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
                      {lesson.scope ?? "session"}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    {lesson.source_lane ? <span>lane {lesson.source_lane}</span> : null}
                    {lesson.created_at ? <span><RelativeTime iso={lesson.created_at} /></span> : null}
                    {!demo ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void retireLesson(lesson.id)}
                      >
                        Retire
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {!demo ? (
            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <BookOpen className="size-4" /> Promote a lesson
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="lesson-title">Title</Label>
                  <Input
                    id="lesson-title"
                    value={lessonTitle}
                    onChange={(event) => setLessonTitle(event.target.value)}
                    placeholder="Check the smoke test first"
                  />
                </div>
                <div className="grid gap-5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="lesson-trigger">Trigger</Label>
                    <Input
                      id="lesson-trigger"
                      value={lessonTrigger}
                      onChange={(event) => setLessonTrigger(event.target.value)}
                      placeholder="When this situation appears"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="lesson-remedy">Remedy</Label>
                    <Input
                      id="lesson-remedy"
                      value={lessonRemedy}
                      onChange={(event) => setLessonRemedy(event.target.value)}
                      placeholder="What to do instead"
                    />
                  </div>
                </div>
                <Button disabled={busy !== null || !lessonTitle.trim()} onClick={() => void addLesson()}>
                  Promote lesson
                </Button>
              </CardContent>
            </Card>
          ) : null}
        </TabsContent>

        <TabsContent value="doc">
          <Card>
            <CardHeader>
              <CardTitle>AGENTS.md export</CardTitle>
              <CardDescription>
                The fenced block OpenBurrow writes into AGENTS.md. Hand-written content outside the markers is never touched.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <pre className="max-h-[28rem] overflow-auto rounded bg-secondary p-3 font-mono text-xs">
                {demo
                  ? "<!-- openburrow:brain:begin -->\n- Persist before you publish (bus.py :: EventBus.emit)\n- Claims are advisory\n<!-- openburrow:brain:end -->"
                  : typeof docState.data?.markdown === "string"
                    ? (docState.data.markdown as string)
                    : JSON.stringify(docState.data ?? { note: "No generated document yet." }, null, 2)}
              </pre>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </SessionPage>
  );
}
