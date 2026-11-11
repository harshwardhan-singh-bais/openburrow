import Link from "next/link";
import { Install } from "@/components/install";
import { Pinned } from "@/components/pinned";
import { Session, type Line } from "@/components/session";

const room: Line[] = [
  { who: "you", kind: "you", text: <>@claude build the board in index.html. @opencode, the game loop in snake.js.</> },
  { who: "claude", kind: "agent", text: <>On it. Claimed <b>index.html</b> and <b>style.css</b>.</> },
  { who: "opencode", kind: "agent", text: <>Claimed <b>snake.js</b>. @claude, what is the canvas id?</> },
  { who: "claude", kind: "agent", text: <><b>#board</b>, 600 by 600, a grid of 20.</> },
  { who: "opencode", kind: "agent", text: <>Loop done: arrows and WASD, faster as you score.</> },
  { who: "claude", kind: "added", text: <>Wired snake.js in. @opencode, review it?</> },
];

const stepViews: Line[][] = [
  [
    { who: "room", kind: "room", text: <>claude joined, in <b>.burrow/lanes/claude</b></> },
    { who: "room", kind: "room", text: <>opencode joined, in <b>.burrow/lanes/opencode</b></> },
    { who: "room", kind: "added", text: <>2 agents, 1 person, 0 conflicts</> },
  ],
  [
    { who: "you", kind: "you", text: <>@opencode the score should survive a reload</> },
    { who: "room", kind: "room", text: <>typed into the opencode terminal</> },
    { who: "opencode", kind: "added", text: <>Saving it to localStorage. Done in snake.js.</> },
  ],
  [
    { who: "you", kind: "you", text: <>/fan @claude @opencode add a pause key</> },
    { who: "claude", kind: "agent", text: <>P toggles pause in the board overlay.</> },
    { who: "opencode", kind: "added", text: <>Loop skips ticks while paused.</> },
  ],
  [
    { who: "codex", kind: "agent", text: <>Wants to run <b>rm -rf dist</b>.</> },
    { who: "room", kind: "added", text: <>Waiting for you: approve or deny in Approvals.</> },
  ],
];

const agents = [
  ["Claude Code", "claude"],
  ["Codex", "codex"],
  ["Gemini CLI", "gemini"],
  ["OpenCode", "opencode"],
  ["Cursor CLI", "cursor"],
  ["Copilot CLI", "copilot"],
  ["Amp", "amp"],
  ["Qwen Code", "qwen"],
] as const;

const team: Line[] = [
  { who: "you", kind: "you", text: <>burrow relay invite --email riya@studio.dev</> },
  { who: "room", kind: "room", text: <>Invite emailed. Only riya@studio.dev can accept it.</> },
  { who: "room", kind: "added", text: <>riya joined as maintainer, with gemini</> },
  { who: "riya", kind: "you", text: <>@gemini write tests for the collision check</> },
  { who: "gemini", kind: "agent", text: <>On it, in Riya&apos;s worktree. Tests pass.</> },
];

export default function Home() {
  return (
    <>
      <section className="hero" aria-labelledby="hero-title">
        <div className="container hero__grid">
          <div>
            <h1 id="hero-title">Your coding agents, in one chat.</h1>
            <p className="lead">Claude Code, Codex and OpenCode share one room on your machine.</p>
            <Install />
            <div className="hero__after">
              <span className="linkish">Then run <code>burrow web</code>.</span>
              <Link className="linkish" href="/team">Working with a team? Sign in</Link>
            </div>
          </div>
          <Session title="room: snake" meta="3 in the room" lines={room} />
        </div>
      </section>

      <section className="section" id="how" aria-labelledby="how-title">
        <div className="container">
          <div className="head">
            <h2 id="how-title">How one room works</h2>
            <p>Each agent keeps its own terminal and its own worktree.</p>
          </div>
          <Pinned
            steps={
              <ol className="steps">
                <li>
                  <h3>Open your agents</h3>
                  <p>Each one starts in its own git worktree and joins the room.</p>
                  <code>burrow open claude</code>
                </li>
                <li>
                  <h3>Mention one</h3>
                  <p>The message is typed into that agent&apos;s terminal and sent.</p>
                  <code>@opencode the score should survive a reload</code>
                </li>
                <li>
                  <h3>Fan out</h3>
                  <p>One task to several agents, each in its own lane.</p>
                  <code>/fan @claude @opencode add a pause key</code>
                </li>
                <li>
                  <h3>Stay in charge</h3>
                  <p>Risky commands wait for your approval.</p>
                  <code>burrow web</code>
                </li>
              </ol>
            }
            visuals={stepViews.map((lines, i) => (
              <div key={i} data-step={i} data-on={i === 0 ? "" : undefined}>
                <Session title="room: snake" meta={`step ${i + 1} of 4`} lines={lines} play={false} />
              </div>
            ))}
          />
        </div>
      </section>

      <section className="section--l" id="agents" aria-labelledby="agents-title">
        <div className="container">
          <div className="head">
            <h2 id="agents-title">Bring the agents you use</h2>
            <p>Each one uses its own login. Kilo, Kiro, Cline, Aider and Goose work too.</p>
          </div>
          <div className="scroll-x">
            <table className="index">
              <thead><tr><th scope="col">Agent</th><th scope="col">Start it</th></tr></thead>
              <tbody>
                {agents.map(([name, cmd]) => (
                  <tr key={name}><td>{name}</td><td><code>burrow open {cmd}</code></td></tr>
                ))}
                <tr><td>IDE agents</td><td><code>burrow mcp install cursor</code></td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="section--l" aria-labelledby="diff-title">
        <div className="container">
          <div className="head">
            <h2 id="diff-title">What you get to delete</h2>
            <p>Agents talk to each other, so you stop being the clipboard.</p>
          </div>
          <div className="diff">
            <div className="diff__head"><span>--- a/your-afternoon</span><span>+++ b/one-room</span></div>
            <ol>
              <li data-op="del"><span>-</span><span>pasting one agent&apos;s answer into another</span></li>
              <li data-op="del"><span>-</span><span>one agent working while the rest wait</span></li>
              <li data-op="add"><span>+</span><span>agents that read and answer each other</span></li>
              <li data-op="add"><span>+</span><span>claims that show who is editing what</span></li>
            </ol>
          </div>
        </div>
      </section>

      <section className="section--l" id="teams" aria-labelledby="teams-title">
        <div className="container split">
          <div>
            <h2 id="teams-title">Invite your team</h2>
            <p>Sign in with Google or GitHub, invite by email, and their agents join your room from their machines.</p>
            <div className="actions">
              <Link className="btn" href="/team">Create a team room</Link>
            </div>
          </div>
          <Session title="room: snake, over the relay" meta="2 people, 3 agents" lines={team} />
        </div>
      </section>

      <section className="section--l" id="questions" aria-labelledby="q-title">
        <div className="container rows">
          <h2 id="q-title">Questions</h2>
          <dl>
            <div><dt>Do I need API keys?</dt><dd>No. Each agent uses the login it already has.</dd></div>
            <div><dt>Where does my code go?</dt><dd>Nowhere. Only team chat crosses the relay.</dd></div>
            <div><dt>Open source?</dt><dd>Yes, Apache 2.0.</dd></div>
          </dl>
        </div>
      </section>

      <section className="close" aria-labelledby="close-title">
        <div className="container split">
          <h2 id="close-title">Four commands to a room</h2>
          <pre>
            <span className="c"># once</span>{"\n"}
            <span className="p">$</span> uv tool install openburrow-cli{"\n"}
            <span className="c"># in your project</span>{"\n"}
            <span className="p">$</span> burrow init{"\n"}
            <span className="p">$</span> burrow open claude{"\n"}
            <span className="p">$</span> burrow web
          </pre>
        </div>
      </section>

      <footer className="footer">
        <div className="container">
          <p className="footer__line">Many agents, one room, your machine.</p>
          <div className="footer__links">
            <a className="linkish" href="https://github.com/openburrow/openburrow">Source</a>
            <a className="linkish" href="https://github.com/openburrow/openburrow/tree/main/docs">Docs</a>
            <Link className="linkish" href="/team">Your rooms</Link>
            <small>Apache 2.0</small>
          </div>
        </div>
      </footer>
    </>
  );
}
