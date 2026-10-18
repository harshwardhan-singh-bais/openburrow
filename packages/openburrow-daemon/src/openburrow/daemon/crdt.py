"""Live CRDT projection for the Brain, plan, and claim board (item 240/ADR 0007).

``crdt_enabled`` used to be a setting with no consumer. ``BrainDoc`` is a
projection of authoritative SQLite state, so the daemon keeps one document per
session and refreshes it from the bus subscription whenever Brain, plan, or
claim state changes. The ``brain.doc`` IPC handler returns the encoded Yjs
update, giving the web frontend a live consumer without making the CRDT part of
any decision path — a malicious or stale client can make its own view wrong but
cannot make the daemon act on it.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from openburrow.brain import BrainDoc, CrdtUnavailableError
from openburrow.core.db.repository import Repository
from openburrow.core.logging import get_logger

if TYPE_CHECKING:
    from openburrow.core.db.engine import Database

log = get_logger(__name__)

_EVENT_PREFIXES = ("brain.", "plan.", "claim.")


class CrdtProjector:
    """Keeps one :class:`BrainDoc` per live session in sync with SQLite."""

    def __init__(self, database: Database, *, repo_id: str) -> None:
        self.database = database
        self.repo_id = repo_id
        self.docs: dict[str, BrainDoc] = {}
        self.last_error: str | None = None

    def document(self, session_id: str) -> BrainDoc:
        doc = self.docs.get(session_id)
        if doc is None:
            doc = BrainDoc(session_id)
            self.docs[session_id] = doc
        return doc

    async def refresh(self, session_id: str) -> BrainDoc:
        """Rebuild the projection from the authoritative rows."""
        async with self.database.session() as db_session:
            repo = Repository(db_session)
            entries = await repo.brain_entries(repo_id=self.repo_id, active_only=True)
            plan = await repo.plan_for_session(session_id)
        doc = self.document(session_id)
        doc.rebuild(entries=entries, plan=plan)
        self.last_error = None
        return doc

    async def apply_event(self, event: dict[str, Any]) -> None:
        """Refresh on events that can change the projected state."""
        event_type = str(event.get("event_type") or "")
        session_id = str(event.get("session_id") or "")
        if not session_id or not event_type.startswith(_EVENT_PREFIXES):
            return
        try:
            await self.refresh(session_id)
        except CrdtUnavailableError as exc:
            # Optional dependency absent: remember why instead of failing the
            # daemon's bus loop. `brain.doc` reports this honestly.
            self.last_error = str(exc)
        except Exception as exc:
            log.warning(
                "brain.crdt.refresh_failed",
                session_id=session_id,
                event_type=event_type,
                error=str(exc),
            )

    @property
    def available(self) -> bool:
        return self.last_error is None


__all__ = ["CrdtProjector"]
