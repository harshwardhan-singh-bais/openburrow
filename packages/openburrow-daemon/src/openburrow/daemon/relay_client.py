"""Outbound relay client (Stage 4, items 62-65; chaos 250).

The daemon dials the relay's ``/rooms/{room}/stream`` WebSocket, authenticates
with a first-frame token (the documented preferred path — a token in the query
string ends up in access logs), and then does one job: every event the local
bus persists is published to the room, and every event the room publishes back
is emitted onto the local bus. Local-first holds: a dead relay never blocks or
loses a local write, it only delays the remote copy of it.

Offline mode (item 64) is therefore not a separate code path — it is this
module with an unconnectable URL. Events accumulate in a bounded local queue
and flush on reconnect. Reconciliation (item 65) is the relay's own ``resume``
frame replayed against the local bus: on reconnect the client sends the seqs it
already has, receives everything after, and re-emits the missed events with
``trust_boundary="relay"`` so downstream consumers can tell a relayed fact from
a local one.

Chaos (item 250) hooks the publish path: with
``chaos_drop_relay_messages`` > 0 the client drops that fraction of outbound
messages deterministically (seeded), which is the fault a reconnect loop exists
to survive.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import random
from typing import TYPE_CHECKING, Any

from openburrow.core.logging import get_logger

if TYPE_CHECKING:
    from openburrow.core.config.settings import Settings

log = get_logger(__name__)

#: Outbound queue bound. Events beyond this are the oldest-dropped: a relay
#: outage longer than the queue is an operator-visible problem (the lag frame
#: says so), not a reason to grow memory without limit.
_QUEUE_MAX_DEFAULT = 10_000

#: Reconnect backoff schedule in seconds. Capped by settings; the steps exist
#: so a flapping relay sees spacing, not a hot loop.
_BACKOFF_STEPS = (1.0, 2.0, 5.0, 10.0, 30.0)

#: Relay frames we accept inbound, after the initial ``hello``.
_INBOUND_TYPES = {"publish", "error", "lag", "pong"}

_PING_INTERVAL_S = 30.0


class RelayClient:
    """Dial the relay, keep the two event streams flowing, survive outages."""

    def __init__(self, settings: Settings, *, room: str = "", origin_repo: str = "") -> None:
        self.settings = settings
        self.room = room or settings.relay_workspace
        self.origin_repo = origin_repo or str(getattr(settings, "relay_owner", "") or "")
        self._since: dict[str, int] = {}
        self._seen_remote: list[str] = []
        self.outbound: asyncio.Queue[dict[str, Any]] = asyncio.Queue(
            maxsize=max(1, settings.relay_queue_max or _QUEUE_MAX_DEFAULT)
        )
        self.dropped_offline = 0
        #: Events deliberately dropped by the chaos injector (item 250/253).
        self.dropped_chaos = 0
        self.published = 0
        self.replayed_from_relay = 0
        self.connected = False
        self._task: asyncio.Task[None] | None = None
        self._stopping = asyncio.Event()
        # Random here is fault *injection*, not security: the seed exists so a
        # chaos run is reproducible, which is the opposite of cryptographic
        # strength. S311's usual concern does not apply.
        self._chaos_rng = random.Random(settings.chaos_seed)  # noqa: S311
        # Subscriptions handed to us by the daemon: the client does not read the
        # bus directly, the daemon wires its own subscription to `offer()`.
        self._emit: Any = None  # async callable(event) -> None, set by the daemon

    # --- daemon wiring ------------------------------------------------------
    def attach(self, emit: Any) -> None:
        """Give the client the coroutine that re-emits relayed events locally."""
        self._emit = emit

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stopping.clear()
            self._task = asyncio.create_task(self._run(), name="relay-client")

    async def stop(self) -> None:
        self._stopping.set()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    # --- status -------------------------------------------------------------
    def status(self) -> dict[str, Any]:
        return {
            "enabled": self.settings.relay_enabled,
            "connected": self.connected,
            "room": self.room,
            "origin_repo": self.origin_repo,
            "queued": self.outbound.qsize(),
            "published": self.published,
            "replayed_from_relay": self.replayed_from_relay,
            "dropped_offline": self.dropped_offline,
            "dropped_chaos": self.dropped_chaos,
        }

    async def _http_get(self, path: str) -> dict[str, Any]:
        import httpx

        token = str(getattr(self, "_active_token", "") or self.settings.relay_token or "")
        if not token:
            return {}
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.get(
                f"{self._http_base()}{path}",
                headers={"authorization": f"Bearer {token}"},
            )
            response.raise_for_status()
            data = response.json()
            return dict(data) if isinstance(data, dict) else {}

    async def room_usage(self) -> dict[str, Any]:
        """Fetch the relay's per-member usage rollup for this room."""
        return await self._http_get(f"/rooms/{self.room}/usage")

    async def presence(self) -> dict[str, Any]:
        """Fetch the relay's current presence snapshot for this room."""
        return await self._http_get(f"/rooms/{self.room}/presence")

    # --- outbound offer -----------------------------------------------------
    def offer(self, event: dict[str, Any]) -> None:
        """Queue one local event for the relay. Never blocks, never raises.

        Called from the bus fan-out, which is on the persist-then-publish
        critical path: any await here would make a remote hop part of a local
        write. Full-queue drops a *counted* oldest event (the queue is FIFO) and
        the count is reported in ``status()``, so the loss is visible rather
        than silent.
        """
        if not self.settings.relay_enabled:
            return
        if self.origin_repo and not event.get("origin_repo"):
            event = {**event, "origin_repo": self.origin_repo}
        seq = event.get("seq")
        if isinstance(seq, int) and seq > 0 and self.origin_repo:
            self._since[self.origin_repo] = max(self._since.get(self.origin_repo, 0), seq)
        if self._chaos_drop():
            self.dropped_chaos += 1
            return
        # Item 201: scrub secret-looking tokens before an event leaves the machine.
        if bool(getattr(self.settings, "secrets_scrub_relay", True)):
            event = self._scrub_event(event)
        try:
            self.outbound.put_nowait(event)
        except asyncio.QueueFull:
            with contextlib.suppress(asyncio.QueueEmpty):
                self.outbound.get_nowait()
                self.dropped_offline += 1
            with contextlib.suppress(asyncio.QueueFull):
                self.outbound.put_nowait(event)

    def _http_base(self) -> str:
        base = str(self.settings.relay_url or "ws://127.0.0.1:8080")
        if base.startswith("wss://"):
            base = "https://" + base[len("wss://") :]
        elif base.startswith("ws://"):
            base = "http://" + base[len("ws://") :]
        return base.rstrip("/")

    async def _ssh_auth_token(self) -> str:
        """Item 243: exchange an SSH key signature for a relay token.

        Signs the relay's challenge with ``ssh-keygen -Y sign`` using the
        configured private key; the public key is read from the key path with
        ``.pub`` or from ``relay_ssh_public_key``.
        """
        import subprocess
        import tempfile
        from pathlib import Path

        import httpx

        key_path = await asyncio.to_thread(
            lambda: Path(str(self.settings.relay_ssh_key)).expanduser()
        )
        if not await asyncio.to_thread(key_path.exists):
            raise RuntimeError(f"SSH key not found: {key_path}")
        pub_path = (
            await asyncio.to_thread(
                lambda: Path(str(self.settings.relay_ssh_public_key)).expanduser()
            )
            if self.settings.relay_ssh_public_key
            else Path(str(key_path) + ".pub")
        )
        if not await asyncio.to_thread(pub_path.exists):
            raise RuntimeError(f"SSH public key not found: {pub_path}")
        public_key = (await asyncio.to_thread(pub_path.read_text, encoding="utf-8")).strip()
        base = self._http_base()
        async with httpx.AsyncClient(timeout=15.0) as client:
            challenge_resp = await client.post(
                f"{base}/auth/ssh/challenge", json={"public_key": public_key}
            )
            challenge_resp.raise_for_status()
            challenge = str(challenge_resp.json()["challenge"])
            with tempfile.TemporaryDirectory() as tmp:
                challenge_file = Path(tmp) / "challenge"
                challenge_file.write_text(challenge, encoding="utf-8")
                proc = await asyncio.to_thread(
                    subprocess.run,
                    [
                        "ssh-keygen",
                        "-Y",
                        "sign",
                        "-f",
                        str(key_path),
                        "-n",
                        "openburrow-relay",
                        str(challenge_file),
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                if proc.returncode != 0:
                    raise RuntimeError(f"ssh-keygen sign failed: {proc.stderr.strip()}")
                sig_path = Path(tmp) / "challenge.sig"
                signature = sig_path.read_text(encoding="utf-8")
            auth_resp = await client.post(
                f"{base}/auth/ssh/auth",
                json={
                    "public_key": public_key,
                    "challenge": challenge,
                    "signature": signature,
                    "ledger_ref": str(getattr(self.settings, "relay_ledger_ref", "") or ""),
                },
            )
            auth_resp.raise_for_status()
            return str(auth_resp.json()["token"])

    @staticmethod
    def _scrub_event(event: dict[str, Any]) -> dict[str, Any]:
        from openburrow.governance import scan_for_secrets, scrub_secrets

        def scrub(value: Any) -> Any:
            if isinstance(value, str):
                return scrub_secrets(value) if scan_for_secrets(value) else value
            if isinstance(value, list):
                return [scrub(item) for item in value]
            if isinstance(value, dict):
                return {key: scrub(item) for key, item in value.items()}
            return value

        cleaned = scrub(event)
        if isinstance(cleaned, dict) and isinstance(cleaned.get("payload"), dict):
            cleaned["payload"]["scrubbed"] = True
        return cleaned

    def _chaos_drop(self) -> bool:
        rate = self.settings.chaos_drop_relay_messages
        return rate > 0 and self._chaos_rng.random() < rate

    # --- the loop -----------------------------------------------------------
    async def _run(self) -> None:
        backoff = 0
        import websockets

        url = self._ws_url()
        while not self._stopping.is_set():
            try:
                token = self.settings.relay_token
                if str(getattr(self.settings, "relay_ssh_key", "") or "") and not token:
                    token = await self._ssh_auth_token()
                self._active_token = token
                async with websockets.connect(
                    url,
                    additional_headers={"authorization": f"Bearer {token}"},
                    open_timeout=10,
                    max_size=16 * 1024 * 1024,
                ) as ws:
                    await self._handshake(ws)
                    self.connected = True
                    backoff = 0
                    log.info("relay.connected", room=self.room, url=url)
                    await self._session(ws)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log.warning("relay.disconnected", error=str(exc), attempt=backoff + 1)
            finally:
                self.connected = False

            if self._stopping.is_set():
                return
            delay = _BACKOFF_STEPS[min(backoff, len(_BACKOFF_STEPS) - 1)]
            cap = self.settings.relay_reconnect_max_s or 60
            await asyncio.sleep(min(delay, float(cap)))
            backoff += 1

    def _ws_url(self) -> str:
        base = self.settings.relay_url
        if base.endswith("/ws"):
            base = base[: -len("/ws")]
        return f"{base}/rooms/{self.room}/stream"

    async def _handshake(self, ws: Any) -> None:
        """First frame auth — the documented preferred path."""
        frame: dict[str, Any] = {
            "type": "auth",
            "token": getattr(self, "_active_token", "") or self.settings.relay_token,
        }
        ledger_ref = str(getattr(self.settings, "relay_ledger_ref", "") or "")
        if ledger_ref:
            frame["ledger_ref"] = ledger_ref
        await ws.send(json.dumps(frame))
        while True:
            raw = await asyncio.wait_for(ws.recv(), timeout=10)
            frame = json.loads(raw)
            kind = frame.get("type")
            if kind == "hello":
                log.debug("relay.hello", connection=frame.get("connection"))
                return
            if kind == "error":
                raise ConnectionError(f"relay refused: {frame.get('code')}: {frame.get('message')}")

    async def _session(self, ws: Any) -> None:
        """One connected session: drain the queue out, pump frames in."""
        if self._since:
            await ws.send(json.dumps({"type": "resume", "since": self._since}))
        receiver = asyncio.create_task(self._receive_loop(ws))
        sender = asyncio.create_task(self._send_loop(ws))
        pinger = asyncio.create_task(self._ping_loop(ws))
        try:
            done, pending = await asyncio.wait(
                {receiver, sender, pinger},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
            for task in done:
                exc = task.exception()
                if exc is not None:
                    raise exc
        finally:
            for task in (receiver, sender, pinger):
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task

    async def _send_loop(self, ws: Any) -> None:
        """Flush the outbound queue in publish batches."""
        while True:
            batch: list[dict[str, Any]] = []
            try:
                event = await asyncio.wait_for(self.outbound.get(), timeout=1.0)
                batch.append(event)
                while len(batch) < 200 and not self.outbound.empty():
                    batch.append(self.outbound.get_nowait())
            except TimeoutError:
                continue
            await ws.send(json.dumps({"type": "publish", "events": [_to_relay(e) for e in batch]}))
            self.published += len(batch)

    def _mark_seen(self, remote: dict[str, Any], since: dict[str, int]) -> bool:
        repo = str(remote.get("origin_repo") or remote.get("repo") or self.room)
        seq = int(remote.get("origin_seq") or remote.get("seq") or 0)
        key = f"{repo}:{seq}" if seq else ""
        if key and key in self._seen_remote:
            return False
        if key:
            self._seen_remote.append(key)
            del self._seen_remote[:-5000]
        if seq:
            since[repo] = max(since.get(repo, 0), seq)
            self._since[repo] = max(self._since.get(repo, 0), seq)
        return True

    async def _receive_loop(self, ws: Any) -> None:
        since: dict[str, int] = dict(self._since)
        while True:
            raw = await ws.recv()
            frame = json.loads(raw)
            kind = frame.get("type")
            if kind in {"event", "publish"}:
                events = frame.get("events") if kind == "publish" else [frame]
                for remote in events or []:
                    if not isinstance(remote, dict):
                        continue
                    if not self._mark_seen(remote, since):
                        continue
                    await self._reemit(remote)
            elif kind == "resume_result":
                for remote in frame.get("events") or []:
                    if not isinstance(remote, dict):
                        continue
                    if not self._mark_seen(remote, since):
                        continue
                    await self._reemit(remote)
            elif kind == "lag" and self._emit is not None:
                # The relay says we are behind: reconcile (item 65) by asking
                # for everything after what we hold.
                await ws.send(json.dumps({"type": "resume", "since": since}))
            elif kind == "error":
                log.warning(
                    "relay.frame_error", code=frame.get("code"), message=frame.get("message")
                )

    async def _ping_loop(self, ws: Any) -> None:
        while True:
            await asyncio.sleep(_PING_INTERVAL_S)
            await ws.send(json.dumps({"type": "ping"}))

    async def _reemit(self, remote: dict[str, Any]) -> None:
        """Re-emit one relayed event onto the local bus.

        Marked with a distinct trust boundary (item 184's spirit): a fact that
        arrived over the relay is not the same class of fact as one observed
        locally, and downstream consumers can filter on it.
        """
        if self._emit is None:
            return
        payload = dict(remote.get("payload") or {})
        payload["relayed"] = True
        payload["relay_room"] = self.room
        if remote.get("origin_repo") is not None:
            payload["origin_repo"] = str(remote.get("origin_repo") or "")
        if remote.get("origin_seq") is not None:
            payload["origin_seq"] = int(remote.get("origin_seq") or 0)
        if remote.get("occurred_at") is not None:
            payload["relay_occurred_at"] = str(remote.get("occurred_at") or "")
        try:
            await self._emit(
                {
                    "event_type": str(remote.get("event_type") or "relay.event"),
                    "session_id": str(remote.get("session_id") or ""),
                    "thread_id": str(remote.get("thread_id") or ""),
                    "lane_id": str(remote.get("lane_id") or ""),
                    "task_id": str(remote.get("task_id") or ""),
                    "task_state": str(remote.get("task_state") or ""),
                    "priority": str(remote.get("priority") or "informative"),
                    "trust_boundary": "relay",
                    "summary": str(remote.get("summary") or ""),
                    "payload": payload,
                    "correlation_id": str(remote.get("correlation_id") or ""),
                }
            )
            self.replayed_from_relay += 1
        except Exception as exc:
            log.warning("relay.reemit_failed", error=str(exc))


def _to_relay(event: dict[str, Any]) -> dict[str, Any]:
    """Local bus event -> relay publish item.

    The relay validates and dedupes on ``(origin_repo, origin_seq)``; the local
    bus calls those ``repo`` and ``seq``. The earlier shape sent only ``repo``
    and ``seq``, so a real relay rejected every daemon event as
    ``missing_origin_repo`` even though the minimal fake relay in the unit tests
    accepted it. Mapping explicitly here fixes both the wrapper test and the
    production path.
    """
    from datetime import UTC, datetime

    origin_repo = str(event.get("origin_repo") or event.get("repo") or "").strip() or "local"
    origin_seq = event.get("origin_seq") or event.get("seq") or 1
    occurred_at = (
        event.get("occurred_at")
        or event.get("at")
        or event.get("created_at")
        or datetime.now(UTC).isoformat()
    )
    return {
        "seq": event.get("seq"),
        "origin_repo": origin_repo,
        "origin_seq": int(origin_seq),
        "occurred_at": occurred_at,
        "event_type": event.get("event_type"),
        "session_id": event.get("session_id"),
        "thread_id": event.get("thread_id"),
        "lane_id": event.get("lane_id"),
        "task_id": event.get("task_id"),
        "task_state": event.get("task_state"),
        "priority": event.get("priority"),
        "trust_boundary": "intra_repo"
        if (event.get("trust_boundary") or "intra_repo") == "intra_repo"
        else event.get("trust_boundary"),
        "summary": (event.get("summary") or "")[:500],
        "payload": event.get("payload") or {},
        "correlation_id": event.get("correlation_id") or "",
        "at": event.get("at") or "",
        "repo": origin_repo,
    }


__all__ = ["RelayClient"]
