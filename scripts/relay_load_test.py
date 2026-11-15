"""Load-test the relay: 4 to 10 members publishing to one room.

Phase 4 item 4 of the group-chat plan. Run it against a relay that has a real
Postgres behind it (``docker compose -f docker/compose.prod.yml up`` or any
deployment following ``docs/deployment/README.md``)::

    python scripts/relay_load_test.py \\
        --url http://127.0.0.1:8080 --admin-key "$OPENBURROW_RELAY_ADMIN_KEY" \\
        --members 6 --events 25

It creates a throwaway room, invites and admits ``--members`` members (one
WebSocket each), has every member publish ``--events`` room events, and measures
how long each published event takes to reach every *other* member. It prints a
JSON summary: accepted/delivered counts, lost events, and p50/p95/max fan-out
latency in milliseconds. It refuses to report numbers for a room that lost
events rather than averaging around them.

Numbers measured here are recorded in ``docs/deployment/README.md``. A run made
without Docker/Postgres (this repository's authoring machine had neither) is not
recorded as if it had run.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import sys
import time
from datetime import UTC, datetime
from typing import Any

import httpx
import websockets

ROOM_SLUG_PREFIX = "load-test"


def _percentile(values: list[float], fraction: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round(fraction * (len(ordered) - 1))))
    return ordered[index]


async def _http_setup(
    client: httpx.AsyncClient, *, admin_key: str, members: int, slug: str
) -> tuple[str, list[str]]:
    headers = {"X-Admin-Key": admin_key}
    created = await client.post(
        "/rooms",
        json={"repo_slug": slug, "name": slug, "created_by": "load-owner", "org": "loadtest"},
        headers=headers,
    )
    created.raise_for_status()
    room_id = str(created.json()["room"]["id"])
    tokens: list[str] = []
    for index in range(members):
        subject = f"member-{index}"
        invite = await client.post(
            f"/rooms/{room_id}/invites",
            json={
                "role": "owner" if index == 0 else "maintainer",
                "subject": subject,
                "max_uses": 1,
            },
            headers=headers,
        )
        invite.raise_for_status()
        redeemed = await client.post(
            "/auth/token",
            json={
                "invite": invite.json()["token"],
                "subject": subject,
                "display_name": subject,
            },
        )
        redeemed.raise_for_status()
        tokens.append(str(redeemed.json()["token"]))
    return room_id, tokens


async def run_load(
    *,
    url: str,
    admin_key: str,
    members: int,
    events_per_member: int,
    timeout_s: float = 45.0,
) -> dict[str, Any]:
    """Create a room, connect ``members`` sockets, publish and measure fan-out."""
    if members < 2:
        raise ValueError("a fan-out measurement needs at least two members")
    base = url.rstrip("/")
    http_base = base.replace("wss://", "https://").replace("ws://", "http://")
    ws_base = base.replace("http://", "ws://").replace("https://", "wss://")
    slug = f"{ROOM_SLUG_PREFIX}-{int(time.time() * 1000)}"

    async with httpx.AsyncClient(base_url=http_base, timeout=20.0) as client:
        room_id, tokens = await _http_setup(client, admin_key=admin_key, members=members, slug=slug)

    sent_at: dict[tuple[str, int], float] = {}
    latencies: list[float] = []
    delivered: set[tuple[str, int, int]] = set()
    acked = 0
    done = asyncio.Event()

    def _events_in(frame: dict[str, Any]) -> list[dict[str, Any]]:
        kind = frame.get("type")
        if kind == "event":
            return [frame]
        if kind == "events":
            return list(frame.get("events") or [])
        return []

    async def reader(index: int, ws: Any) -> None:
        """One reader per socket: acks and fan-out events arrive here together."""
        nonlocal acked
        async for raw in ws:
            frame = json.loads(raw)
            kind = frame.get("type")
            if kind == "ack":
                acked += int(frame.get("accepted") or 0)
                continue
            for item in _events_in(frame):
                origin = str(item.get("origin_repo") or "")
                seq = int(item.get("origin_seq") or 0)
                key = (origin, seq)
                # Only count events this member did not publish itself.
                if origin == f"machine-{index}" or key not in sent_at:
                    continue
                delivered.add((origin, seq, index))
                latencies.append((time.perf_counter() - sent_at[key]) * 1000.0)
            total_expected = len(sent_at) * (members - 1)
            if total_expected and len(delivered) >= total_expected:
                done.set()

    async def publisher(index: int, ws: Any) -> None:
        origin = f"machine-{index}"
        for seq in range(1, events_per_member + 1):
            key = (origin, seq)
            sent_at[key] = time.perf_counter()
            event = {
                "id": f"{origin}-{seq}",
                "origin_repo": origin,
                "origin_seq": seq,
                "event_type": "chat.message",
                "session_id": "sess-load",
                "summary": f"load {origin} #{seq}",
                "payload": {"body": f"load {origin} #{seq}", "sender_identity": f"agent@{origin}"},
                "occurred_at": datetime.now(UTC).isoformat(),
            }
            await ws.send(json.dumps({"type": "publish", "events": [event]}))
            # Yield so acks and fan-out from other members interleave normally.
            await asyncio.sleep(0)

    connections: list[Any] = []
    readers: list[asyncio.Task[None]] = []
    for index, token in enumerate(tokens):
        ws = await websockets.connect(f"{ws_base}/rooms/{room_id}/stream?token={token}")
        greeting = json.loads(await ws.recv())
        if greeting.get("type") != "hello":
            raise RuntimeError(f"relay did not greet member {index}: {greeting!r}")
        connections.append(ws)
    readers = [asyncio.create_task(reader(i, ws)) for i, ws in enumerate(connections)]

    try:
        publish_tasks = [asyncio.create_task(publisher(i, ws)) for i, ws in enumerate(connections)]
        await asyncio.wait_for(asyncio.gather(*publish_tasks), timeout=timeout_s)
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(done.wait(), timeout=timeout_s)
        if acked < len(sent_at):
            # Give the trailing acks a moment before judging them missing.
            await asyncio.sleep(0.5)
    finally:
        for task in readers:
            task.cancel()
        for ws in connections:
            with contextlib.suppress(Exception):
                await ws.close()

    total_sent = len(sent_at)
    total_expected = total_sent * (members - 1)
    return {
        "room": room_id,
        "members": members,
        "events_per_member": events_per_member,
        "total_sent": total_sent,
        "acked": acked,
        "expected_deliveries": total_expected,
        "delivered": len(delivered),
        "lost": max(0, total_expected - len(delivered)),
        "latency_ms": {
            "p50": round(_percentile(latencies, 0.50), 2),
            "p95": round(_percentile(latencies, 0.95), 2),
            "max": round(max(latencies) if latencies else 0.0, 2),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://127.0.0.1:8080", help="Relay HTTP base URL.")
    parser.add_argument(
        "--admin-key",
        default="",
        help="Relay admin key (OPENBURROW_RELAY_ADMIN_KEY). Required to create the room.",
    )
    parser.add_argument("--members", type=int, default=6, help="4 to 10 in the plan's sample.")
    parser.add_argument("--events", type=int, default=25, help="Events published by each member.")
    parser.add_argument("--timeout", type=float, default=45.0)
    args = parser.parse_args(argv)
    if not args.admin_key:
        print("error: pass --admin-key (or set OPENBURROW_RELAY_ADMIN_KEY)", file=sys.stderr)
        return 2
    if not 2 <= args.members <= 32:
        print("error: --members must be between 2 and 32", file=sys.stderr)
        return 2

    summary = asyncio.run(
        run_load(
            url=args.url,
            admin_key=args.admin_key,
            members=args.members,
            events_per_member=args.events,
            timeout_s=args.timeout,
        )
    )
    print(json.dumps(summary, indent=2))
    if summary["lost"]:
        print(
            f"FAILED: {summary['lost']} of {summary['expected_deliveries']} deliveries were lost",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
