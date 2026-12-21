# Burrow World and the dashboard shell

The dashboard is a Next.js App Router app whose browser code reaches the daemon only
through its route handlers. The browser never opens the daemon socket; `daemon-bridge.ts`
keeps the endpoint on the server. That is the same security boundary the CLI has, with
filesystem permissions on the socket instead of a network port.

## Layout

```
apps/web/src/
  app/                      pages: board, world, chat, plan, changes, approvals,
                            negotiations, governance, recovery, sessions/new,
                            harnesses, reels, relay, system
  app/api/                  control-plane bridge (sessions, lanes, bus, tasks,
                            approvals, messages, plan, claims, governance, review,
                            resume, adapters, daemon, relay)
  components/
    app-shell.tsx           rail + topbar + alert strip + palette
    session-provider.tsx    active session, polling, demo switch, alerts
    command-palette.tsx     Ctrl/Cmd-K or `/`; navigation, session switch, panic
    sidebar.tsx topbar.tsx alert-strip.tsx panic-controls.tsx
    world/world-scene.tsx   React lifecycle around the Three.js engine
    world/lane-drawer.tsx   lane inspector + prompt/stop controls
    world/pro-view.tsx      dense table view with start-lane form
    harness-badge.tsx       colour + shape + glyph identity
  lib/
    event-contract.ts       event type → channel / reaction / alert
    harness-identity.ts     fixed harness colours and shapes
    demo-session.ts         deterministic fixture
    world/voxel.ts          valley terrain, pavilion layout, claim conflict
    world/textures.ts       procedural block textures and materials
    world/actors.ts         plush harness mascots and crates
    world/wildlife.ts       birds, animals, fireflies
    world/world-overlay.ts  DOM labels and speech bubbles projected from 3D
    world/world-engine.ts   renderer, camera, animation, raycasting, event playback
    use-session-data.ts     incremental bus feed with clean session resets
```

## Routes and controls

| Route | Purpose |
|---|---|
| `/` | Board: open sessions, active lanes, alerts, runtime |
| `/world` | Burrow World; world/pro toggle; lane drawer |
| `/chat` | A2A chat room with channels and human message composer |
| `/sessions/new` | New task with lane templates and harness availability |
| `/plan` | Plan steps, dependencies and fallback generation |
| `/changes` | Claims table, collisions, worktrees, review exchange |
| `/approvals` | Approval inbox with approve / edit-approve / deny |
| `/negotiations` | ACP negotiation theatre |
| `/governance` | Delegation ledger, audit report, attacks-caught scorecard |
| `/recovery` | Recovery status, dead letters, breakers, resume |
| `/harnesses` | Adapter probe, first-run checklist, custom adapters |
| `/reels`, `/relay`, `/system` | Existing replay, relay and system pages |

Global shortcuts: `Ctrl/Cmd-K` or `/` opens the command palette, `P` switches to Pro
view, `W` switches to World view (outside text fields). `Escape` closes the palette,
drawer and panic dialog.

`Panic` is a two-step confirmation that stops every running lane in the session,
reports partial failures explicitly, and can also pause lane admission through
`daemon.pause_admission` (resumable from the same dialog). It keeps worktrees,
branches and the bus log.

The lane drawer has a live terminal transcript (from the per-lane JSONL log), a
persisted human-typing lock (`lane.lock`, which makes `lane.prompt` refuse with a
blocked-lane error until released), authority scope and trust-boundary display,
cost/token and breaker readout, a "why blocked" list, and a per-file rollback
(`lane.rollback`, `git checkout -- <path>` inside the lane worktree after a
two-step confirmation).

World v2 adds drag interactions and navigation: drag one character onto another to
open an A2A ask from the source lane to the target, drag a plan-step chip from the
tray onto a lane to claim/delegate it, click a tunnel hit-volume to open that
lane's thread, and governance/policy/denial events spawn an intruder at the gate
that links to the Governance Wall. The guided tour appears once and can be reset
from Preferences.

## The voxel scene

The scene is an open cherry-blossom valley, at least 200×200 blocks: a central pond
with a torii deck, a stream, terraced hills, a second hill pond, a hillside pagoda,
five houses and a jittered grove of cherry trees hung with lanterns and string lights.
There is one pavilion per lane on a ring whose radius grows with the lane count, so
four Claude lanes plus three Codex lanes give seven pavilions and seven avatars.
Blocks use procedural 16×16 textures (`world/textures.ts`) and an original pink/white
palette, never Minecraft assets. Terrain is chunked into 40-block `InstancedMesh`es so
frustum culling works; canopy-interior leaves are culled at build time.

Lighting is PBR (`MeshStandardMaterial`, a Preetham sky baked to a PMREM environment,
ACES tone mapping, bloom). Seasons (spring, summer, autumn, winter, or a cycle) and
time of day (cycle, day, sunset, night) are toolbar choices stored in localStorage;
a season change rebuilds terrain (about 0.2 s). `world/wildlife.ts` adds birds,
rabbits, foxes, deer, butterflies by day and fireflies at night.

Performance: the simulation clock pauses while the tab is hidden or the canvas is off
screen, so agents do not act out events nobody is watching. Shadows render on demand
(when the focus moves or every 10 frames), the far plane follows the fog, and the
pixel ratio adapts between 0.5× and 1× to hold frame time.

Camera modes: 3D (orbit), Map (top), Side, Explore (walk with WASD, Shift, Space; `E`
talks to the nearest agent), Agent eyes (first person from a lane's avatar) and Follow
(third person behind a lane, with a ride-along HUD of its status, claims and latest
events; `‹ ›` or arrow keys switch lanes). A click raycasts against avatars and crates
and opens the lane drawer. Avatars are plush mascots per harness (`world/actors.ts`);
state drives posture, and `bus.message`, `negotiation.*` and `handoff.*` events trigger
walks between pavilions and speech bubbles. Overlapping active claims pulse a red ring
around the affected crates. Explore mode collides with terrain height only: trunks and
railings can be walked through.

The React component owns creation/disposal only. `sync(snapshot)` diffs lane and claim
identities and replays events newer than the last sequence. DOM labels and bubbles live
in an overlay that is positioned by projecting anchors each frame, so text stays crisp
and accessible and React does not re-render at 60fps.

If WebGL is unavailable (a headless browser or a machine without GPU), or the
operator selects 2D/static rendering or reduced motion in Preferences, the component
falls back to a labelled chamber roster with the same drawer controls instead of a
blank box.

Connection resilience: `ConnectionBanner` surfaces daemon-unreachable retries, an
API-version mismatch (`daemon.status.api_version` vs `WEB_API_VERSION`), relay
offline/queued counts, and a live-stream polling fallback. The browser uses an SSE
stream first and the seq cursor poll as fallback; both dedupe by `seq`.

## Demo mode

Append `?demo=1` to any route (or use the sidebar/palette demo button). The provider
swaps in `demo-session.ts`: one session, seven lanes (three Claude Code, two Codex,
one Crush, one Gemini), claims with a collision, approvals, tasks, plan and events. On `/world`
the demo replays its events every 6.5 s so the valley stays alive. Every mutating action is disabled with a visible
read-only note. The demo never writes to the daemon and the provider never falls back
to demo data when a live session is missing — empty states say so.

## Verification

```bash
cd apps/web
npm run typecheck
npm run lint
npm run test
npm run build
```

The Python browser E2E in `packages/openburrow-daemon/tests/test_browser_e2e.py`
drives the dashboard with a real daemon and headless Chrome; it is marked `browser` and
skips when `agent-browser` or `node_modules` is absent. It exercises the dashboard,
World drawer, Ship, Git, Brain, Handoffs, Policy, Logs and the demo World tour with
console/4xx/5xx checks.
