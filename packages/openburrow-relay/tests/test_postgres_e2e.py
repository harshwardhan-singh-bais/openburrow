"""Live Postgres relay end-to-end tests (items 231, 232, 235-241)."""

from __future__ import annotations

import asyncio
import os
import shutil
import socket
import subprocess
import sys
import time
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from openburrow.relay.app import create_app
from openburrow.relay.config import RelaySettings
from openburrow.relay.metrics import build_metrics

pytestmark = pytest.mark.integration

TEST_SECRET = "relay-postgres-e2e-secret-long-enough-for-hs256"
ADMIN_KEY = "operator-e2e-secret"


_DOCKER = shutil.which("docker") or "docker"


def _docker_available() -> bool:
    if not shutil.which("docker"):
        return False
    try:
        proc = subprocess.run(  # noqa: S603
            [_DOCKER, "info", "--format", "{{.ServerVersion}}"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return proc.returncode == 0


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture(scope="module")
def postgres_url() -> Iterator[str]:
    """A live Postgres URL from the env, or a temporary Docker container."""
    configured = os.environ.get("OPENBURROW_TEST_DB_URL")
    if configured:
        yield configured
        return
    if not _docker_available():
        pytest.skip("set OPENBURROW_TEST_DB_URL or start Docker to run Postgres relay tests")
    port = _free_port()
    name = f"openburrow-pg-{uuid.uuid4().hex[:10]}"
    run = subprocess.run(  # noqa: S603 - test container command
        [
            _DOCKER,
            "run",
            "-d",
            "--rm",
            "--name",
            name,
            "-e",
            "POSTGRES_USER=burrow",
            "-e",
            "POSTGRES_PASSWORD=burrow",
            "-e",
            "POSTGRES_DB=burrow_test",
            "-p",
            f"127.0.0.1:{port}:5432",
            "postgres:17-alpine",
        ],
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    if run.returncode != 0:
        pytest.skip(f"could not start Postgres container: {run.stderr.strip()[:300]}")
    try:
        deadline = time.time() + 90
        ready = False
        while time.time() < deadline:
            check = subprocess.run(  # noqa: S603 - docker resolved from PATH
                ["docker", "exec", name, "pg_isready", "-U", "burrow", "-d", "burrow_test"],  # noqa: S607
                capture_output=True,
                timeout=10,
                check=False,
            )
            if check.returncode == 0:
                ready = True
                break
            time.sleep(0.5)
        if not ready:
            pytest.skip("Postgres container did not become ready")
        # pg_isready can succeed a beat before the server accepts SSL upgrades.
        time.sleep(1.0)
        yield f"postgresql://burrow:burrow@127.0.0.1:{port}/burrow_test"
    finally:
        subprocess.run(  # noqa: S603 - cleanup of the test container
            [_DOCKER, "rm", "-f", name],
            capture_output=True,
            timeout=30,
            check=False,
        )


def _settings(db_url: str) -> RelaySettings:
    return RelaySettings.from_env(
        {
            "OPENBURROW_RELAY_JWT_SECRET": TEST_SECRET,
            "OPENBURROW_RELAY_DB_URL": db_url,
            "OPENBURROW_RELAY_ADMIN_KEY": ADMIN_KEY,
            "OPENBURROW_RELAY_LOG_LEVEL": "CRITICAL",
            "OPENBURROW_RELAY_LOG_FORMAT": "console",
            "OPENBURROW_RELAY_AUTO_SCHEMA": "1",
            "OPENBURROW_RELAY_RETENTION_DAYS": "0",
        }
    )


def _client(settings: RelaySettings) -> TestClient:
    app = create_app(settings, metrics=build_metrics(), auto_schema=True)
    return TestClient(app)


def _create_room(
    client: TestClient, slug: str, org: str, owner_subject: str
) -> tuple[str, str, dict[str, str]]:
    """Create a room and bootstrap its first owner; returns (room_id, token, headers)."""
    created = client.post(
        "/rooms",
        json={"repo_slug": slug, "name": slug, "created_by": owner_subject, "org": org},
        headers={"X-Admin-Key": ADMIN_KEY},
    )
    assert created.status_code == 201, created.text
    room_id = created.json()["room"]["id"]
    invite = client.post(
        f"/rooms/{room_id}/invites",
        json={"role": "owner", "subject": owner_subject, "max_uses": 1},
        headers={"X-Admin-Key": ADMIN_KEY},
    )
    assert invite.status_code == 201, invite.text
    token = invite.json()["token"]
    redeemed = client.post(
        "/auth/token",
        json={"invite": token, "subject": owner_subject, "display_name": owner_subject},
    )
    assert redeemed.status_code == 200, redeemed.text
    access = redeemed.json()["token"]
    return room_id, access, {"Authorization": f"Bearer {access}"}


def test_relay_runs_end_to_end_on_postgres(postgres_url: str) -> None:
    """Item 231: relay starts, provisions, auths, publishes and tails on Postgres."""
    settings = _settings(postgres_url)
    with _client(settings) as client:
        ready = client.get("/readyz")
        assert ready.status_code == 200, ready.text
        assert ready.json()["ok"] is True

        room_id, token, headers = _create_room(client, "github.com/acme/one", "acme", "ada")
        assert token

        # Publish through the HTTP path, then read it back.
        event = {
            "id": "msg_1",
            "origin_repo": "repo_a",
            "origin_seq": 1,
            "event_type": "lane.output.result",
            "session_id": "sess_1",
            "summary": "done",
            "payload": {"tokens": 120, "sender_human": "ada", "cost_usd": 0.02},
            "occurred_at": datetime.now(UTC).isoformat(),
        }
        published = client.post(
            f"/rooms/{room_id}/events", json={"events": [event]}, headers=headers
        )
        assert published.status_code == 200, published.text
        assert published.json()["accepted"] == 1

        tail = client.get(f"/rooms/{room_id}/events?since=repo_a:0", headers=headers)
        assert tail.status_code == 200, tail.text
        body = tail.json()
        assert body["count"] == 1
        assert body["events"][0]["origin_seq"] == 1

        # Item 237: usage attribution is recorded for the room.
        usage = client.get(f"/rooms/{room_id}/usage", headers=headers)
        assert usage.status_code == 200, usage.text
        assert usage.json()["totals"]["tokens"] == 120
        assert usage.json()["by_member"]["ada"]["events"] == 1

        # Item 232: org listing returns the room to its member.
        org_rooms = client.get("/orgs/acme/rooms", headers=headers)
        assert org_rooms.status_code == 200
        assert [r["id"] for r in org_rooms.json()["rooms"]] == [room_id]

        # WebSocket path works against the same live database.
        with client.websocket_connect(f"/rooms/{room_id}/stream?token={token}") as ws:
            hello = ws.receive_json()
            assert hello["type"] == "hello"
            # Publish via HTTP while the socket is open; the hub fans it out.
            second = dict(event, id="msg_2", origin_seq=2, event_type="lane.output.diff")
            client.post(f"/rooms/{room_id}/events", json={"events": [second]}, headers=headers)
            received = ws.receive_json()
            assert received.get("type") in {"event", "events"}

        # Item 235: tenant quota is enforced per org.
        quota_settings = RelaySettings.from_env(
            {
                "OPENBURROW_RELAY_JWT_SECRET": TEST_SECRET,
                "OPENBURROW_RELAY_DB_URL": postgres_url,
                "OPENBURROW_RELAY_ADMIN_KEY": ADMIN_KEY,
                "OPENBURROW_RELAY_LOG_LEVEL": "CRITICAL",
                "OPENBURROW_RELAY_QUOTA_SESSIONS": "1",
                "OPENBURROW_RELAY_AUTO_SCHEMA": "1",
            }
        )
        with _client(quota_settings) as qclient:
            # acme already has 1 room from the client above; a second must be refused.
            refused = qclient.post(
                "/rooms",
                json={"repo_slug": "github.com/acme/two", "org": "acme"},
                headers={"X-Admin-Key": ADMIN_KEY},
            )
            assert refused.status_code == 429, refused.text
            assert refused.json()["error"]["code"] == "openburrow.relay_quota_exceeded"


def test_two_tenants_are_isolated_on_one_relay(postgres_url: str) -> None:
    """Item 241: two simulated tenants on one relay cannot see each other."""
    settings = _settings(postgres_url)
    with _client(settings) as client:
        alpha_room, _alpha_token, alpha_headers = _create_room(
            client, "github.com/alpha/repo", "tenant-alpha", "alpha-owner"
        )
        beta_room, _beta_token, beta_headers = _create_room(
            client, "github.com/beta/repo", "tenant-beta", "beta-owner"
        )
        assert alpha_room != beta_room

        event = {
            "id": "msg_alpha",
            "origin_repo": "alpha_repo",
            "origin_seq": 1,
            "event_type": "lane.output.result",
            "summary": "alpha secret",
            "payload": {"sender_human": "alpha-owner", "tokens": 10},
            "occurred_at": datetime.now(UTC).isoformat(),
        }
        assert (
            client.post(
                f"/rooms/{alpha_room}/events", json={"events": [event]}, headers=alpha_headers
            ).status_code
            == 200
        )

        # Beta cannot read alpha's room events, room metadata, or usage.
        assert client.get(f"/rooms/{alpha_room}/events", headers=beta_headers).status_code in {
            403,
            404,
        }
        assert client.get(f"/rooms/{alpha_room}", headers=beta_headers).status_code in {403, 404}
        assert client.get(f"/rooms/{alpha_room}/usage", headers=beta_headers).status_code in {
            403,
            404,
        }

        # Org listings only show rooms the caller is a member of.
        alpha_list = client.get("/orgs/tenant-alpha/rooms", headers=beta_headers)
        assert alpha_list.status_code == 200
        assert alpha_list.json()["rooms"] == []
        beta_list = client.get("/orgs/tenant-beta/rooms", headers=beta_headers)
        assert beta_list.status_code == 200
        assert [r["id"] for r in beta_list.json()["rooms"]] == [beta_room]
        alpha_own = client.get("/orgs/tenant-alpha/rooms", headers=alpha_headers)
        assert [r["id"] for r in alpha_own.json()["rooms"]] == [alpha_room]

        # Same-room member roles still work: owner can invite a second member.
        invite = client.post(
            f"/rooms/{alpha_room}/invites",
            json={"role": "maintainer", "subject": "alpha-dev", "max_uses": 1},
            headers=alpha_headers,
        )
        assert invite.status_code == 201, invite.text
        redeem = client.post(
            "/auth/token",
            json={"invite": invite.json()["token"], "subject": "alpha-dev"},
        )
        assert redeem.status_code == 200
        dev_headers = {"Authorization": f"Bearer {redeem.json()['token']}"}
        assert client.get(f"/rooms/{alpha_room}/events", headers=dev_headers).status_code == 200
        assert client.get(f"/rooms/{beta_room}/events", headers=dev_headers).status_code in {
            403,
            404,
        }

        # Item 240: Brain sharing is opt-in and gated by relay config.
        no_share = client.post(
            f"/rooms/{alpha_room}/brain/share", json={"enabled": True}, headers=alpha_headers
        )
        assert no_share.status_code == 400
        brain_get = client.get(f"/rooms/{alpha_room}/brain", headers=alpha_headers)
        assert brain_get.status_code == 400

    # Item 236/240: fair scheduling and brain sharing toggles parse and run.
    enabled_settings = RelaySettings.from_env(
        {
            "OPENBURROW_RELAY_JWT_SECRET": TEST_SECRET,
            "OPENBURROW_RELAY_DB_URL": postgres_url,
            "OPENBURROW_RELAY_ADMIN_KEY": ADMIN_KEY,
            "OPENBURROW_RELAY_LOG_LEVEL": "CRITICAL",
            "OPENBURROW_RELAY_SHARE_BRAIN": "1",
            "OPENBURROW_RELAY_FAIR_SCHEDULING": "1",
            "OPENBURROW_RELAY_AUTO_SCHEMA": "1",
        }
    )
    with _client(enabled_settings) as client:
        room_id, _token, headers = _create_room(
            client, "github.com/org/brain", "tenant-brain", "brain-owner"
        )
        share = client.post(
            f"/rooms/{room_id}/brain/share", json={"enabled": True}, headers=headers
        )
        assert share.status_code == 200, share.text
        brain = client.get(f"/rooms/{room_id}/brain", headers=headers)
        assert brain.status_code == 200
        assert brain.json()["version"] == 0


def _start_relay_process(db_url: str) -> tuple[subprocess.Popen[bytes], str]:
    """Run the real relay under uvicorn, so WebSocket fan-out is measured live."""
    port = _free_port()
    env = dict(os.environ)
    env.update(
        {
            "OPENBURROW_RELAY_JWT_SECRET": TEST_SECRET,
            "OPENBURROW_RELAY_DB_URL": db_url,
            "OPENBURROW_RELAY_ADMIN_KEY": ADMIN_KEY,
            "OPENBURROW_RELAY_AUTO_SCHEMA": "1",
            "OPENBURROW_RELAY_RETENTION_DAYS": "0",
            # Every simulated member signs in from 127.0.0.1, so the per-address
            # auth limit (burst 10) would throttle the load test, not the relay.
            "OPENBURROW_RELAY_AUTH_BURST": "100",
            "OPENBURROW_RELAY_LOG_LEVEL": "CRITICAL",
            "OPENBURROW_RELAY_LOG_FORMAT": "console",
        }
    )
    proc = subprocess.Popen(  # noqa: S603 - fixed argv built here
        [
            sys.executable,
            "-m",
            "openburrow.relay",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
        ],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return proc, f"http://127.0.0.1:{port}"


def _wait_ready(url: str, timeout_s: float = 45.0) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            response = httpx.get(f"{url}/readyz", timeout=2.0)
            if response.status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.4)
    raise AssertionError(f"relay at {url} did not become ready")


def test_relay_load_four_to_ten_members(postgres_url: str) -> None:
    """Phase 4 item 4: 4 to 10 members on one room, no lost deliveries.

    The numbers themselves are measured by ``scripts/relay_load_test.py`` and
    recorded in ``docs/deployment/README.md``; this test is the CI gate that the
    measurement still holds — every published event reaches every other member.
    """
    import importlib.util

    repo_root = Path(__file__).resolve().parents[3]
    spec = importlib.util.spec_from_file_location(
        "relay_load_test", repo_root / "scripts" / "relay_load_test.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    run_load = module.run_load

    proc, url = _start_relay_process(postgres_url)
    try:
        _wait_ready(url)
        for members in (4, 10):
            summary = asyncio.run(
                run_load(
                    url=url,
                    admin_key=ADMIN_KEY,
                    members=members,
                    events_per_member=10,
                )
            )
            assert summary["acked"] == summary["total_sent"], summary
            assert summary["lost"] == 0, summary
            assert summary["delivered"] == summary["expected_deliveries"], summary
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()


# --------------------------------------------------------------------------
# Accounts: Clerk sign-in, rooms, email invites, members (fake Clerk issuer)
# --------------------------------------------------------------------------
def _fake_clerk() -> tuple[Any, str]:
    """An RSA key plus its JWKS JSON, standing in for Clerk's signing keys."""
    import json as _json

    from cryptography.hazmat.primitives.asymmetric import rsa
    from jwt.algorithms import RSAAlgorithm

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = _json.loads(RSAAlgorithm.to_jwk(key.public_key()))
    jwk.update({"kid": "test-kid", "use": "sig", "alg": "RS256"})
    return key, _json.dumps({"keys": [jwk]})


def _session(key: Any, issuer: str, sub: str, email: str, name: str) -> str:
    import jwt as _jwt

    now = int(time.time())
    claims = {"sub": sub, "iss": issuer, "iat": now, "exp": now + 60, "email": email, "name": name}
    return _jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test-kid"})


def test_accounts_rooms_invites_and_members(
    postgres_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from jwt import PyJWKClient

    key, jwks = _fake_clerk()
    issuer = "https://clerk.test"
    # Serve the JWKS from memory instead of the network.
    monkeypatch.setattr(PyJWKClient, "fetch_data", lambda _self: __import__("json").loads(jwks))
    settings = RelaySettings.from_env(
        {
            "OPENBURROW_RELAY_JWT_SECRET": TEST_SECRET,
            "OPENBURROW_RELAY_DB_URL": postgres_url,
            "OPENBURROW_RELAY_LOG_LEVEL": "CRITICAL",
            "OPENBURROW_RELAY_LOG_FORMAT": "console",
            "OPENBURROW_RELAY_AUTO_SCHEMA": "1",
            "OPENBURROW_RELAY_CLERK_ISSUER": issuer,
            "OPENBURROW_RELAY_WEB_URL": "https://openburrow.test",
        }
    )
    tag = uuid.uuid4().hex[:8]
    titan = {
        "Authorization": "Bearer "
        + _session(key, issuer, f"u_t{tag}", f"titan{tag}@x.dev", "Titan")
    }
    riya = {
        "Authorization": "Bearer " + _session(key, issuer, f"u_r{tag}", f"riya{tag}@x.dev", "Riya")
    }
    eve = {
        "Authorization": "Bearer " + _session(key, issuer, f"u_e{tag}", f"eve{tag}@x.dev", "Eve")
    }

    with _client(settings) as http:
        assert http.get("/me").status_code == 401  # no session
        room = http.post("/me/rooms", json={"name": "snake"}, headers=titan).json()["room"]
        assert room["role"] == "owner"

        sent = http.post(
            f"/me/rooms/{room['id']}/invites", json={"email": f"riya{tag}@x.dev"}, headers=titan
        ).json()
        assert sent["url"].startswith("https://openburrow.test/invite/")

        # The wrong account cannot accept, and does not burn the single use.
        wrong = http.post("/me/invites/accept", json={"invite": sent["token"]}, headers=eve)
        assert wrong.status_code == 401, wrong.text
        assert "different email" in wrong.text
        ok = http.post("/me/invites/accept", json={"invite": sent["token"]}, headers=riya)
        assert ok.status_code == 200, ok.text
        assert ok.json()["room"]["role"] == "maintainer"

        # Riya sees the room; a maintainer cannot invite or change roles.
        assert [r["id"] for r in http.get("/me", headers=riya).json()["rooms"]] == [room["id"]]
        assert (
            http.post(f"/me/rooms/{room['id']}/invites", json={}, headers=riya).status_code == 403
        )

        members = http.get(f"/me/rooms/{room['id']}/members", headers=titan).json()["members"]
        by_name = {m["name"]: m for m in members}
        assert set(by_name) == {"Titan", "Riya"}

        # The last owner cannot be demoted or removed.
        demote = http.patch(
            f"/me/rooms/{room['id']}/members/{by_name['Titan']['id']}",
            json={"role": "viewer"},
            headers=titan,
        )
        assert demote.status_code == 403

        # A room token from a session works on the bus like an invite's would.
        rt = http.post(f"/me/rooms/{room['id']}/token", headers=riya).json()
        assert (
            http.get(
                f"/rooms/{room['id']}", headers={"Authorization": f"Bearer {rt['token']}"}
            ).status_code
            == 200
        )

        # `burrow login`: a CLI token works like a session, and logout kills it.
        cli = http.post("/me/cli-token", headers=titan).json()["token"]
        cli_h = {"Authorization": f"Bearer {cli}"}
        assert http.get("/me", headers=cli_h).json()["user"]["name"] == "Titan"
        # A CLI token is not a room token, and a room token is not a CLI token.
        assert http.get(f"/rooms/{room['id']}", headers=cli_h).status_code == 401
        time.sleep(1.1)  # revocation compares whole seconds
        assert http.post("/me/logout", headers=cli_h).status_code == 200
        assert http.get("/me", headers=cli_h).status_code == 401

        # Removal takes effect at once for account routes.
        gone = http.delete(f"/me/rooms/{room['id']}/members/{by_name['Riya']['id']}", headers=titan)
        assert gone.status_code == 200
        assert http.get(f"/me/rooms/{room['id']}/members", headers=riya).status_code == 403
