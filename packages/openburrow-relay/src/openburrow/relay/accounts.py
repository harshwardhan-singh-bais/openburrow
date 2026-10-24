"""Accounts: sign in with Clerk (Google, GitHub), own rooms, invite by email.

The website and ``burrow login`` both hold a Clerk session; every route here
takes it as a bearer token. A signed-in user creates rooms (owner), invites
people by email or link, manages members, and exchanges their session for the
same room token a daemon uses on ``/auth/token``. So the bus, the socket and
the doc sync do not know accounts exist: they still see a room token.

Rejected: room tokens for the website too. A room token is per room and lives
for hours; the website needs one identity across all of a user's rooms, and a
removed member must lose access at once. So account routes resolve the role
from the database on every call, never from a token's claims.
"""

from __future__ import annotations

import time
from typing import Any

import jwt
from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, Field

from openburrow.core.logging import get_logger
from openburrow.relay.clerk import ClerkIdentity, ClerkVerifier
from openburrow.relay.errors import AuthError, BadRequestError, NotAMemberError, TenantQuotaError
from openburrow.relay.mailer import send_invite_email
from openburrow.relay.models import Member, Room, RoomRole, User, role_at_least
from openburrow.relay.security import extract_bearer, issue_token
from openburrow.relay.state import AppState

log = get_logger(__name__)

router = APIRouter(prefix="/me", tags=["accounts"])

#: Rooms one account may own. A room is a tenancy boundary (see create_room in
#: routes.py), so self-service creation is capped rather than unbounded.
MAX_OWNED_ROOMS = 25

#: ``burrow login`` tokens. Signed by the relay, not Clerk: a Clerk session token
#: lives 60s and refreshing it needs a browser. Revoked with ``tokens_valid_after``.
CLI_AUDIENCE = "openburrow-cli"
CLI_TOKEN_TTL_S = 30 * 24 * 60 * 60


class NewRoom(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    repo_slug: str = Field(default="", max_length=300)


class NewInvite(BaseModel):
    role: str = Field(default="maintainer", max_length=32)
    #: Empty makes a shareable link; set, only that address can accept.
    email: str = Field(default="", max_length=320)
    days: int = Field(default=7, ge=1, le=30)
    max_uses: int = Field(default=1, ge=1, le=100)


class AcceptInvite(BaseModel):
    invite: str = Field(min_length=8, max_length=512)


class RoleChange(BaseModel):
    role: str = Field(max_length=32)


def _state(request: Request) -> AppState:
    state: AppState = request.app.state.relay
    return state


def _verifier(state: AppState) -> ClerkVerifier:
    # One per AppState so its JWKS cache lives as long as the app.
    verifier = state.extras.get("clerk")
    if verifier is None:
        verifier = ClerkVerifier(state.settings)
        state.extras["clerk"] = verifier
    assert isinstance(verifier, ClerkVerifier)
    return verifier


def _issue_cli_token(state: AppState, user: User) -> tuple[str, int]:
    now = int(time.time())
    expires = now + CLI_TOKEN_TTL_S
    claims = {
        "sub": user.id,
        "iss": state.settings.jwt_issuer,
        "aud": CLI_AUDIENCE,
        "iat": now,
        "exp": expires,
    }
    return jwt.encode(claims, state.settings.jwt_secret, algorithm="HS256"), expires


async def _user_from_cli_token(state: AppState, token: str) -> User | None:
    """The user a relay-issued CLI token names, or None if it is not one."""
    try:
        claims = jwt.decode(
            token,
            state.settings.jwt_secret,
            algorithms=["HS256"],
            audience=CLI_AUDIENCE,
            issuer=state.settings.jwt_issuer,
        )
    except jwt.ExpiredSignatureError as exc:
        raise AuthError("your CLI login expired", hint="Run `burrow login` again.") from exc
    except jwt.InvalidTokenError:
        return None
    user = await state.store.get_user(str(claims.get("sub") or ""))
    revoked = user.tokens_valid_after if user else None
    if user is None or (revoked is not None and int(claims["iat"]) < int(revoked.timestamp())):
        raise AuthError("this CLI login was signed out", hint="Run `burrow login` again.")
    return user


async def current_user(request: Request, authorization: str | None) -> User:
    """The signed-in user, from a Clerk session or a CLI token; created on first sight."""
    state = _state(request)
    token = extract_bearer(authorization)
    if token is None:
        raise AuthError(
            "sign in first",
            hint="Send `Authorization: Bearer <Clerk session token>`, or run `burrow login`.",
        )
    # Room tokens share the secret but not the audience, so one can never pass here.
    cli_user = await _user_from_cli_token(state, token)
    if cli_user is not None:
        return cli_user
    identity: ClerkIdentity = _verifier(state).verify(token)
    return await state.store.upsert_user(
        clerk_id=identity.clerk_id,
        email=identity.email,
        name=identity.name,
        avatar_url=identity.avatar_url,
    )


async def _role_in(state: AppState, room_id: str, user: User) -> tuple[Room, Member]:
    room = await state.store.require_room(room_id)
    member = await state.store.get_member(room.id, user.subject)
    if member is None:
        raise NotAMemberError(
            f"you are not a member of room {room_id!r}",
            hint="Accept an invite to this room first.",
            context={"room": room_id},
        )
    return room, member


def _require(member: Member, needed: RoomRole, room_id: str) -> None:
    if not role_at_least(member.room_role, needed):
        raise NotAMemberError(
            f"this needs the {needed} role; you are {member.room_role}",
            hint="Ask a room owner.",
            context={"room": room_id, "required": str(needed)},
        )


def _parse_role(raw: str) -> RoomRole:
    try:
        return RoomRole(raw)
    except ValueError as exc:
        raise BadRequestError(
            f"unknown role {raw!r}",
            hint=f"Valid roles are: {', '.join(str(r) for r in RoomRole)}.",
        ) from exc


def _room_view(room: Room, member: Member | None = None) -> dict[str, Any]:
    view: dict[str, Any] = {
        "id": room.id,
        "name": room.name,
        "repo_slug": room.repo_slug,
        "created_at": room.created_at.isoformat(),
    }
    if member is not None:
        view["role"] = str(member.room_role)
    return view


def _user_view(user: User) -> dict[str, Any]:
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "avatar_url": user.avatar_url,
        "subject": user.subject,
    }


@router.get("")
async def me(request: Request, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    """Who I am, and every room I am in."""
    state = _state(request)
    user = await current_user(request, authorization)
    rooms = []
    for room in await state.store.list_rooms_for(user.subject):
        member = await state.store.get_member(room.id, user.subject)
        rooms.append(_room_view(room, member))
    return {"user": _user_view(user), "rooms": rooms}


@router.post("/cli-token")
async def cli_token(
    request: Request, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    """Mint a 30-day CLI token. The website calls this for ``burrow login``."""
    state = _state(request)
    user = await current_user(request, authorization)
    token, expires = _issue_cli_token(state, user)
    log.info("relay.cli_token_issued", user=user.id)
    return {"token": token, "expires_at": expires, "user": _user_view(user)}


@router.post("/logout")
async def logout(
    request: Request, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    """Sign out every CLI on every machine for this account."""
    state = _state(request)
    user = await current_user(request, authorization)
    await state.store.revoke_user_tokens(user.id)
    return {"ok": True}


@router.post("/rooms", status_code=201)
async def create_room(
    request: Request, body: NewRoom, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    """Create a room and become its owner."""
    state = _state(request)
    user = await current_user(request, authorization)
    owned = await state.store.rooms_for_org(user.subject)
    if len(owned) >= MAX_OWNED_ROOMS:
        raise TenantQuotaError(
            f"you already own {len(owned)} rooms",
            hint="Archive a room you no longer use.",
            context={"quota": MAX_OWNED_ROOMS},
        )
    room = await state.store.create_room(
        # The slug is the idempotency key for operator provisioning; an account
        # room gets a private one so two users' "snake" rooms never collide.
        repo_slug=f"{user.id}/{body.repo_slug or body.name}",
        name=body.name,
        created_by=user.subject,
        org=user.subject,
    )
    member, _ = await state.store.upsert_member(
        room_id=room.id,
        subject=user.subject,
        display_name=user.name or user.email,
        role=RoomRole.OWNER,
    )
    log.info("relay.account_room_created", room=room.id, user=user.id)
    return {"room": _room_view(room, member)}


@router.get("/rooms/{room_id}/members")
async def members(
    request: Request, room_id: str, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    state = _state(request)
    user = await current_user(request, authorization)
    room, me_member = await _role_in(state, room_id, user)
    rows = [
        {
            "id": m.id,
            "subject": m.subject,
            "name": m.display_name,
            "role": str(m.room_role),
            "joined_at": m.joined_at.isoformat(),
            "last_seen_at": m.last_seen_at.isoformat() if m.last_seen_at else None,
            "you": m.id == me_member.id,
        }
        for m in await state.store.list_members(room.id)
    ]
    return {"room": _room_view(room, me_member), "members": rows}


@router.patch("/rooms/{room_id}/members/{member_id}")
async def change_role(
    request: Request,
    room_id: str,
    member_id: str,
    body: RoleChange,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    state = _state(request)
    user = await current_user(request, authorization)
    room, me_member = await _role_in(state, room_id, user)
    _require(me_member, RoomRole.OWNER, room.id)
    member = await state.store.set_member_role(room.id, member_id, _parse_role(body.role))
    return {"id": member.id, "role": str(member.room_role)}


@router.delete("/rooms/{room_id}/members/{member_id}")
async def remove(
    request: Request,
    room_id: str,
    member_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Remove a member. Owners remove anyone; anyone may remove themself (leave)."""
    state = _state(request)
    user = await current_user(request, authorization)
    room, me_member = await _role_in(state, room_id, user)
    if member_id != me_member.id:
        _require(me_member, RoomRole.OWNER, room.id)
    await state.store.remove_member(room.id, member_id)
    return {"removed": member_id}


@router.post("/rooms/{room_id}/invites", status_code=201)
async def invite(
    request: Request,
    room_id: str,
    body: NewInvite,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Invite by email or make a link. Returns the link once; it is not stored."""
    state = _state(request)
    user = await current_user(request, authorization)
    room, me_member = await _role_in(state, room_id, user)
    _require(me_member, RoomRole.OWNER, room.id)
    role = _parse_role(body.role)
    if role == RoomRole.OWNER:
        raise BadRequestError(
            "invite as maintainer or viewer, then promote",
            hint="Ownership is given to someone already in the room.",
        )
    email = body.email.strip().lower()
    if email and ("@" not in email or len(email) < 3):
        raise BadRequestError("that does not look like an email address")
    token, record = await state.store.create_invite(
        room_id=room.id,
        role=role,
        created_by=user.subject,
        days=body.days,
        max_uses=1 if email else body.max_uses,
        label=email or "link",
        email=email,
    )
    base = state.settings.web_url
    url = f"{base}/invite/{token}" if base else ""
    emailed = False
    if email and url:
        emailed = await send_invite_email(
            state.settings, to=email, inviter=user.name or user.email, room=room.name, url=url
        )
    return {
        "id": record.id,
        "role": str(role),
        "email": email,
        "expires_at": record.expires_at.isoformat(),
        "token": token,
        "url": url,
        "emailed": emailed,
        "join_command": f"burrow login && burrow relay join --room {room.id}",
    }


@router.post("/invites/accept")
async def accept(
    request: Request, body: AcceptInvite, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    """Accept an invite as the signed-in user."""
    state = _state(request)
    user = await current_user(request, authorization)
    room, member, _ = await state.store.redeem_invite(
        token=body.invite,
        subject=user.subject,
        display_name=user.name or user.email,
        email=user.email,
    )
    log.info("relay.invite_accepted", room=room.id, user=user.id)
    return {"room": _room_view(room, member)}


@router.post("/rooms/{room_id}/token")
async def room_token(
    request: Request, room_id: str, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    """Exchange a session for a room token, the one daemons put on the bus.

    This is how ``burrow login`` connects a daemon to a room without an invite.
    """
    state = _state(request)
    user = await current_user(request, authorization)
    room, member = await _role_in(state, room_id, user)
    token, claims = issue_token(
        state.settings,
        room=room.id,
        member=member.id,
        subject=user.subject,
        role=member.room_role,
    )
    state.metrics.tokens_issued.inc()
    return {
        "token": token,
        "room": room.id,
        "role": str(member.room_role),
        "expires_in": claims.ttl_remaining,
    }


__all__ = ["MAX_OWNED_ROOMS", "current_user", "router"]
