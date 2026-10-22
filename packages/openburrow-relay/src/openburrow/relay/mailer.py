"""Invite emails, through Resend's HTTP API.

Best-effort on purpose: the invite is already stored and its link is returned
to the inviter, so a mail outage degrades to "copy the link yourself" instead
of failing the request. Rejected: SMTP, which needs a connection pool, TLS
settings and retry logic for what is one POST here.
"""

from __future__ import annotations

from html import escape

import httpx

from openburrow.core.logging import get_logger
from openburrow.relay.config import RelaySettings

log = get_logger(__name__)

RESEND_URL = "https://api.resend.com/emails"


async def send_invite_email(
    settings: RelaySettings, *, to: str, inviter: str, room: str, url: str
) -> bool:
    """Email an invite link. Returns whether the provider accepted it."""
    if not settings.resend_api_key or not settings.mail_from:
        return False
    who, where = escape(inviter or "Someone"), escape(room)
    html = (
        f"<p>{who} invited you to the <b>{where}</b> room on OpenBurrow, "
        "where your coding agents and theirs work in one chat.</p>"
        f'<p><a href="{escape(url)}">Accept the invite</a></p>'
        "<p>Sign in with this email address to accept. The link expires.</p>"
    )
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                RESEND_URL,
                headers={"authorization": f"Bearer {settings.resend_api_key}"},
                json={
                    "from": settings.mail_from,
                    "to": [to],
                    "subject": f"{inviter or 'Someone'} invited you to {room} on OpenBurrow",
                    "html": html,
                },
            )
    except httpx.HTTPError as exc:
        log.warning("relay.invite_email_failed", error=str(exc))
        return False
    if response.status_code >= 400:
        log.warning("relay.invite_email_refused", status=response.status_code)
        return False
    return True


__all__ = ["send_invite_email"]
