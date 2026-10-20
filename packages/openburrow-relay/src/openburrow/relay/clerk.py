"""Verify Clerk session tokens, so Google and GitHub sign-in reach the relay.

Clerk signs each session token (RS256) with keys it publishes as JWKS. The
relay checks the signature, expiry, issuer and, when configured, the
authorized party (the website origin that obtained the token). Nothing else
is trusted from the client.

Rejected: calling Clerk's backend API on every request. That needs the secret
key on the relay, adds a network round trip to each call, and fails closed
whenever Clerk is slow. JWKS keys are fetched once and cached; a token signed
by a rotated key triggers one refetch.

The token's email and name come from claims you add in Clerk's dashboard
(Sessions -> Customize session token):
``{"email": "{{user.primary_email_address}}", "name": "{{user.full_name}}",
"picture": "{{user.image_url}}"}``. Without ``email``, email invites cannot be
accepted, and the relay says so rather than guessing.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import jwt
from jwt import PyJWKClient

from openburrow.relay.config import RelaySettings
from openburrow.relay.errors import AdminSurfaceDisabledError, AuthError

#: Allowed clock skew between Clerk and this host. Clerk session tokens live 60s
#: and are refreshed by the client, so a small leeway avoids spurious 401s.
LEEWAY_S = 10


@dataclass(frozen=True, slots=True)
class ClerkIdentity:
    clerk_id: str
    email: str
    name: str
    avatar_url: str


class ClerkVerifier:
    """Checks Clerk session JWTs against the issuer's published keys."""

    def __init__(self, settings: RelaySettings) -> None:
        self._settings = settings
        self._jwks: PyJWKClient | None = None
        if settings.clerk_issuer:
            url = settings.clerk_jwks_url or f"{settings.clerk_issuer}/.well-known/jwks.json"
            # lifespan: keys are cached for an hour, refetched on an unknown kid.
            self._jwks = PyJWKClient(url, cache_keys=True, lifespan=3600)

    @property
    def enabled(self) -> bool:
        return self._jwks is not None

    def verify(self, token: str) -> ClerkIdentity:
        if self._jwks is None:
            raise AdminSurfaceDisabledError(
                "account sign-in is not configured on this relay",
                hint="Set OPENBURROW_RELAY_CLERK_ISSUER to your Clerk issuer URL.",
                context={"surface": "accounts"},
            )
        try:
            key = self._jwks.get_signing_key_from_jwt(token).key
            claims: dict[str, Any] = jwt.decode(
                token,
                key,
                algorithms=["RS256"],
                issuer=self._settings.clerk_issuer,
                leeway=LEEWAY_S,
                options={"require": ["exp", "iat", "sub", "iss"], "verify_aud": False},
            )
        except jwt.ExpiredSignatureError as exc:
            raise AuthError("your session expired", hint="Sign in again.") from exc
        except (jwt.InvalidTokenError, jwt.PyJWKClientError) as exc:
            raise AuthError(
                "that sign-in token is not valid", hint="Sign in again.", context={"why": str(exc)}
            ) from exc

        parties = self._settings.clerk_authorized_parties
        azp = str(claims.get("azp") or "").rstrip("/")
        if parties and azp and azp not in parties:
            # Clerk sets azp to the origin that requested the token; a token
            # minted for some other site must not be replayed here.
            raise AuthError("that sign-in token is for a different site", context={"azp": azp})

        return ClerkIdentity(
            clerk_id=str(claims["sub"]),
            email=str(claims.get("email") or "").strip().lower(),
            name=str(claims.get("name") or "").strip(),
            avatar_url=str(claims.get("picture") or "").strip(),
        )


__all__ = ["LEEWAY_S", "ClerkIdentity", "ClerkVerifier"]
