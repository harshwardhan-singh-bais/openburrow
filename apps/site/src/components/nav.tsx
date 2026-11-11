import Link from "next/link";
import { Show, SignInButton, UserButton } from "@clerk/nextjs";

export function Nav() {
  return (
    <header className="nav">
      <div className="container nav__row">
        <Link className="wordmark" href="/">burrow</Link>
        <nav aria-label="Main">
          <ul className="nav__links">
            <li><Link href="/#how">How it works</Link></li>
            <li><Link href="/#agents">Agents</Link></li>
            <li><Link href="/#teams">Teams</Link></li>
            <li><Link href="/#questions">Questions</Link></li>
          </ul>
        </nav>
        <div className="nav__end">
          <a href="https://github.com/openburrow/openburrow">Source</a>
          <Show when="signed-out">
            <SignInButton mode="redirect">
              <button className="btn btn--quiet" type="button">Sign in</button>
            </SignInButton>
          </Show>
          <Show when="signed-in">
            <Link href="/team">Your rooms</Link>
            <UserButton />
          </Show>
        </div>
      </div>
    </header>
  );
}
