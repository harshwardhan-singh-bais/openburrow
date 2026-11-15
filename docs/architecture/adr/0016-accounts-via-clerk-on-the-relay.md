# 0016 — Accounts are Clerk identities verified by the relay

**Status:** Accepted

## Context

Teams worked only through invite tokens and SSH keys: no account, no email
invites, no way to list or remove members, no Google or GitHub sign-in. A
product needs all of those, and the local daemon must keep working with none.

## Decision

- **Clerk owns sign-in; the relay owns authority.** The website (`apps/site`)
  signs people in with Clerk (Google, GitHub). Every account route on the relay
  (`/me/...`) takes the Clerk session token as a bearer and verifies it against
  Clerk's JWKS (`relay/clerk.py`). Rooms, roles, invites and members stay in the
  relay's Postgres; Clerk knows nothing about them.
- **Membership still keys on `Member.subject`.** An account's subject is
  `user:<id>`, beside the existing invite and `ssh:` subjects, so every existing
  room, token and WebSocket path is unchanged. A signed-in user gets the same
  room JWT an invite would have issued (`POST /me/rooms/{id}/token`).
- **Email invites bind to an address.** The relay refuses an email invite from
  an account with any other email, before counting the use, so a forwarded link
  is useless and a wrong account cannot burn a single-use invite.
- **The CLI gets a relay-signed token.** `burrow login` opens the website, which
  mints a 30-day token on the relay (`aud=openburrow-cli`) and hands it to a
  loopback port with a state check. `burrow logout` revokes every CLI token for
  the account (`tokens_valid_after`).
- **Rooms never lose their last owner.** Demoting or removing it is refused.

## Rejected

- **Clerk Organizations as rooms.** Ties the room model, which the relay and the
  daemon already own, to a vendor's, and breaks invite- and SSH-only members.
- **Calling Clerk's backend API per request.** Puts the Clerk secret key on the
  relay and a network call on every request; JWKS needs neither.
- **Storing Clerk session tokens in the CLI.** They live 60 seconds and refresh
  only in a browser.
- **SMTP for invite mail.** One Resend POST instead; mail is best-effort because
  the invite link is always returned to the inviter.

## Consequences

- The relay needs `OPENBURROW_RELAY_CLERK_ISSUER`; without it account routes
  answer 403 and everything else works as before.
- The Clerk session token must carry `email` (and ideally `name`, `picture`)
  claims, configured once in Clerk's dashboard.
- Removing a member takes effect at once on account routes; a room JWT already
  issued stays valid until it expires (`token_ttl_s`).
