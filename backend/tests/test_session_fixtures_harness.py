import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List

import httpx
import pytest

from scripts import run_sessions_live_with_fixtures as harness

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key"
TEST_ADMIN_KEY = "test-admin-placeholder-key"
USER1_EMAIL = "user1@example.com"
USER1_PASSWORD = "Password123!"
USER2_EMAIL = "user2@example.com"
USER2_PASSWORD = "Password456!"
USER2_ID = "22222222-2222-2222-2222-222222222222"
USER2_TOKEN = "user2-jwt-token"


@pytest.fixture(autouse=True)
def configure_harness_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", TEST_SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", TEST_PUBLISHABLE_KEY)
    monkeypatch.setenv("TEST_ADMIN_SERVICE_ROLE_KEY", TEST_ADMIN_KEY)
    monkeypatch.setenv("TEST_USER_EMAIL", USER1_EMAIL)
    monkeypatch.setenv("TEST_USER_PASSWORD", USER1_PASSWORD)
    monkeypatch.setenv("TEST_USER2_EMAIL", USER2_EMAIL)
    monkeypatch.setenv("TEST_USER2_PASSWORD", USER2_PASSWORD)


def _mock_sync_http(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> List[httpx.Request]:
    captured: List[httpx.Request] = []

    def _wrapped(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return handler(request)

    transport = httpx.MockTransport(_wrapped)
    real_client = httpx.Client

    def _client_factory(*args, **kwargs):
        kwargs["transport"] = transport
        return real_client(*args, **kwargs)

    monkeypatch.setattr(harness.httpx, "Client", _client_factory)
    return captured


def test_happy_path_provisions_4_fixtures_strips_admin_key_and_cleans_up(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    created: Dict[str, str] = {}
    deleted_ids: List[str] = []
    seq = 0

    def handler(req: httpx.Request) -> httpx.Response:
        nonlocal seq
        url = str(req.url)
        if req.method == "POST" and "/rest/v1/sessions" in url:
            seq += 1
            body = json.loads(req.content.decode("utf-8"))
            assert body["title"].startswith(harness.SYNTHETIC_TITLE_PREFIX)
            sid = f"00000000-0000-0000-0000-00000000000{seq}"
            created[sid] = body["title"]
            return httpx.Response(201, json=[{"id": sid, "title": body["title"]}])
        if req.method == "POST" and "/auth/v1/token" in url:
            return httpx.Response(
                200, json={"access_token": USER2_TOKEN, "user": {"id": USER2_ID}}
            )
        if req.method == "POST" and "/rest/v1/session_registrations" in url:
            assert req.headers.get("authorization") == f"Bearer {USER2_TOKEN}"
            assert req.headers.get("apikey") == TEST_PUBLISHABLE_KEY
            return httpx.Response(201, json=[{"id": "reg-1", "session_id": "s-full"}])
        if req.method == "GET" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            return httpx.Response(200, json=[{"id": sid, "title": created[sid]}])
        if req.method == "DELETE" and "/rest/v1/sessions" in url:
            assert req.url.params["title"] == f"like.{harness.SYNTHETIC_TITLE_PREFIX}*"
            sid = req.url.params["id"].removeprefix("eq.")
            deleted_ids.append(sid)
            return httpx.Response(200, json=[{"id": sid}])
        raise AssertionError(f"Unexpected request: {req.method} {url}")

    _mock_sync_http(monkeypatch, handler)

    captured_subproc: Dict[str, Any] = {}

    def fake_run(cmd, *, cwd=None, env=None, check=False):
        captured_subproc["cmd"] = cmd
        captured_subproc["env"] = env
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(harness.subprocess, "run", fake_run)

    exit_code = harness.run_workflow()
    output = capsys.readouterr().out

    assert exit_code == 0
    assert len(created) == 4
    assert set(deleted_ids) == set(created.keys())
    assert "--allow-registration-tests" in captured_subproc["cmd"]
    assert captured_subproc["env"]["TEST_ADMIN_SERVICE_ROLE_KEY"] == ""
    assert captured_subproc["env"]["SUPABASE_SERVICE_ROLE_KEY"] == ""
    assert TEST_ADMIN_KEY not in captured_subproc["env"].values()
    assert captured_subproc["env"]["TEST_ONE_SEAT_SESSION_ID"] in created
    assert captured_subproc["env"]["TEST_FULL_SESSION_ID"] in created
    assert captured_subproc["env"]["TEST_ENDED_SESSION_ID"] in created
    # Never print any secret
    assert TEST_ADMIN_KEY not in output
    assert USER1_PASSWORD not in output
    assert USER2_PASSWORD not in output
    assert USER2_TOKEN not in output


def test_partial_provisioning_failure_cleans_up_earlier_fixtures_and_skips_subprocess(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: Dict[str, str] = {}
    deleted_ids: List[str] = []
    seq = 0

    def handler(req: httpx.Request) -> httpx.Response:
        nonlocal seq
        url = str(req.url)
        if req.method == "POST" and "/rest/v1/sessions" in url:
            seq += 1
            if seq == 3:
                return httpx.Response(500, text="boom")
            body = json.loads(req.content.decode("utf-8"))
            sid = f"00000000-0000-0000-0000-00000000000{seq}"
            created[sid] = body["title"]
            return httpx.Response(201, json=[{"id": sid, "title": body["title"]}])
        if req.method == "GET" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            return httpx.Response(200, json=[{"id": sid, "title": created[sid]}])
        if req.method == "DELETE" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            deleted_ids.append(sid)
            return httpx.Response(200, json=[{"id": sid}])
        raise AssertionError(f"Unexpected request: {req.method} {url}")

    _mock_sync_http(monkeypatch, handler)
    monkeypatch.setattr(
        harness.subprocess,
        "run",
        lambda *a, **kw: (_ for _ in ()).throw(AssertionError("subprocess should not run")),
    )

    exit_code = harness.run_workflow()
    assert exit_code == 1
    assert len(created) == 2
    assert set(deleted_ids) == set(created.keys())


def test_subprocess_test_failure_still_cleans_up_all_fixtures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: Dict[str, str] = {}
    deleted_ids: List[str] = []
    seq = 0

    def handler(req: httpx.Request) -> httpx.Response:
        nonlocal seq
        url = str(req.url)
        if req.method == "POST" and "/rest/v1/sessions" in url:
            seq += 1
            body = json.loads(req.content.decode("utf-8"))
            sid = f"00000000-0000-0000-0000-00000000000{seq}"
            created[sid] = body["title"]
            return httpx.Response(201, json=[{"id": sid, "title": body["title"]}])
        if req.method == "POST" and "/auth/v1/token" in url:
            return httpx.Response(
                200, json={"access_token": USER2_TOKEN, "user": {"id": USER2_ID}}
            )
        if req.method == "POST" and "/rest/v1/session_registrations" in url:
            return httpx.Response(201, json=[{"id": "reg-1", "session_id": "s-full"}])
        if req.method == "GET" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            return httpx.Response(200, json=[{"id": sid, "title": created[sid]}])
        if req.method == "DELETE" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            deleted_ids.append(sid)
            return httpx.Response(200, json=[{"id": sid}])
        raise AssertionError(f"Unexpected request: {req.method} {url}")

    _mock_sync_http(monkeypatch, handler)
    monkeypatch.setattr(
        harness.subprocess,
        "run",
        lambda cmd, **kw: subprocess.CompletedProcess(cmd, 1),
    )

    exit_code = harness.run_workflow()
    assert exit_code == 1
    assert len(created) == 4
    assert set(deleted_ids) == set(created.keys())


def test_cleanup_refuses_to_delete_unrelated_session_without_synthetic_prefix(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    delete_called = False

    def handler(req: httpx.Request) -> httpx.Response:
        nonlocal delete_called
        if req.method == "GET":
            return httpx.Response(
                200,
                json=[{"id": "real-session-1", "title": "Real Production Yoga Class"}],
            )
        if req.method == "DELETE":
            delete_called = True
            return httpx.Response(200, json=[])
        raise AssertionError(f"Unexpected {req.method}")

    _mock_sync_http(monkeypatch, handler)

    with harness.httpx.Client() as client:
        deleted_count, failed_ids = harness.cleanup_created_sessions(
            client,
            supabase_url=TEST_SUPABASE_URL,
            service_role_key=TEST_ADMIN_KEY,
            created_session_ids=["real-session-1"],
        )

    assert delete_called is False
    assert deleted_count == 0
    assert failed_ids == ["real-session-1"]


def test_missing_admin_key_fails_cleanly_without_http_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("TEST_ADMIN_SERVICE_ROLE_KEY", raising=False)
    captured = _mock_sync_http(
        monkeypatch,
        lambda req: (_ for _ in ()).throw(AssertionError("No HTTP calls expected")),
    )

    exit_code = harness.run_workflow()
    assert exit_code == 1
    assert len(captured) == 0


def test_run_workflow_returns_1_when_subprocess_succeeds_but_cleanup_fails(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    created: Dict[str, str] = {}
    attempted_deletes: List[str] = []
    seq = 0

    def handler(req: httpx.Request) -> httpx.Response:
        nonlocal seq
        url = str(req.url)
        if req.method == "POST" and "/rest/v1/sessions" in url:
            seq += 1
            body = json.loads(req.content.decode("utf-8"))
            sid = f"00000000-0000-0000-0000-00000000000{seq}"
            created[sid] = body["title"]
            return httpx.Response(201, json=[{"id": sid, "title": body["title"]}])
        if req.method == "POST" and "/auth/v1/token" in url:
            return httpx.Response(
                200, json={"access_token": USER2_TOKEN, "user": {"id": USER2_ID}}
            )
        if req.method == "POST" and "/rest/v1/session_registrations" in url:
            return httpx.Response(201, json=[{"id": "reg-1", "session_id": "s-full"}])
        if req.method == "GET" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            return httpx.Response(200, json=[{"id": sid, "title": created[sid]}])
        if req.method == "DELETE" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            attempted_deletes.append(sid)
            if sid.endswith("2"):
                return httpx.Response(500, text="cleanup error")
            return httpx.Response(200, json=[{"id": sid}])
        raise AssertionError(f"Unexpected request: {req.method} {url}")

    _mock_sync_http(monkeypatch, handler)
    monkeypatch.setattr(
        harness.subprocess,
        "run",
        lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0),
    )

    exit_code = harness.run_workflow()
    output = capsys.readouterr().out

    assert exit_code == 1
    assert set(attempted_deletes) == set(created.keys())
    assert "00000000-0000-0000-0000-000000000002" in output
    assert TEST_ADMIN_KEY not in output


@pytest.mark.parametrize("failure_stage", ["auth", "registration"])
def test_user2_setup_failure_cleans_up_all_4_fixtures_and_skips_subprocess(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    failure_stage: str,
) -> None:
    created: Dict[str, str] = {}
    deleted_ids: List[str] = []
    seq = 0

    def handler(req: httpx.Request) -> httpx.Response:
        nonlocal seq
        url = str(req.url)
        if req.method == "POST" and "/rest/v1/sessions" in url:
            seq += 1
            body = json.loads(req.content.decode("utf-8"))
            sid = f"00000000-0000-0000-0000-00000000000{seq}"
            created[sid] = body["title"]
            return httpx.Response(201, json=[{"id": sid, "title": body["title"]}])
        if req.method == "POST" and "/auth/v1/token" in url:
            if failure_stage == "auth":
                return httpx.Response(401, json={"error": "invalid_grant"})
            return httpx.Response(
                200, json={"access_token": USER2_TOKEN, "user": {"id": USER2_ID}}
            )
        if req.method == "POST" and "/rest/v1/session_registrations" in url:
            assert failure_stage == "registration"
            return httpx.Response(409, json={"message": "conflict"})
        if req.method == "GET" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            return httpx.Response(200, json=[{"id": sid, "title": created[sid]}])
        if req.method == "DELETE" and "/rest/v1/sessions" in url:
            sid = req.url.params["id"].removeprefix("eq.")
            deleted_ids.append(sid)
            return httpx.Response(200, json=[{"id": sid}])
        raise AssertionError(f"Unexpected request: {req.method} {url}")

    _mock_sync_http(monkeypatch, handler)
    monkeypatch.setattr(
        harness.subprocess,
        "run",
        lambda *a, **kw: (_ for _ in ()).throw(AssertionError("subprocess should not run")),
    )

    exit_code = harness.run_workflow()
    output = capsys.readouterr().out

    assert exit_code == 1
    assert len(created) == 4
    assert set(deleted_ids) == set(created.keys())
    assert TEST_ADMIN_KEY not in output
    assert USER2_PASSWORD not in output
    assert USER2_TOKEN not in output


def test_cleanup_resilience_continues_after_http_error_500_and_empty_delete(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    id_network = "00000000-0000-0000-0000-000000000011"
    id_500 = "00000000-0000-0000-0000-000000000012"
    id_empty = "00000000-0000-0000-0000-000000000013"
    id_ok = "00000000-0000-0000-0000-000000000014"
    unrelated_id = "99999999-9999-9999-9999-999999999999"

    titles = {
        id_network: f"{harness.SYNTHETIC_TITLE_PREFIX} Network Error Session",
        id_500: f"{harness.SYNTHETIC_TITLE_PREFIX} Server Error Session",
        id_empty: f"{harness.SYNTHETIC_TITLE_PREFIX} Empty Delete Session",
        id_ok: f"{harness.SYNTHETIC_TITLE_PREFIX} Healthy Synthetic Session",
        unrelated_id: "Real Production Session",
    }
    targeted_ids: List[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        sid = req.url.params["id"].removeprefix("eq.")
        targeted_ids.append(sid)
        assert sid != unrelated_id
        if req.method == "GET":
            if sid == id_network:
                raise httpx.ConnectError("simulated network outage", request=req)
            if sid == id_500:
                return httpx.Response(500, text="internal server error")
            return httpx.Response(200, json=[{"id": sid, "title": titles[sid]}])
        if req.method == "DELETE":
            assert req.url.params["title"] == f"like.{harness.SYNTHETIC_TITLE_PREFIX}*"
            if sid == id_empty:
                return httpx.Response(200, json=[])
            if sid == id_ok:
                return httpx.Response(200, json=[{"id": sid}])
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    _mock_sync_http(monkeypatch, handler)

    with harness.httpx.Client() as client:
        deleted_count, failed_ids = harness.cleanup_created_sessions(
            client,
            supabase_url=TEST_SUPABASE_URL,
            service_role_key=TEST_ADMIN_KEY,
            created_session_ids=[id_network, id_500, id_empty, id_ok],
        )

    assert deleted_count == 1
    assert failed_ids == [id_network, id_500, id_empty]
    assert unrelated_id not in targeted_ids
    assert id_ok in targeted_ids


def test_fixture_payloads_satisfy_database_schema_constraints() -> None:
    now = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)
    payloads = harness._build_fixture_payloads("abcd1234", now_utc=now)
    assert set(payloads.keys()) == {"upcoming", "one_seat", "full", "ended"}

    parsed_starts: Dict[str, datetime] = {}
    parsed_ends: Dict[str, datetime] = {}

    for key, payload in payloads.items():
        title = payload["title"]
        description = payload["description"]
        category = payload["category"]
        organizer = payload["organizer_name"]
        location = payload["location"]
        image_url = payload["image_url"]
        capacity = payload["capacity"]

        assert isinstance(title, str) and title.startswith(harness.SYNTHETIC_TITLE_PREFIX)
        assert 1 <= len(title.strip()) <= 200
        assert isinstance(description, str) and len(description.strip()) > 0
        assert len(description) <= 5000
        assert isinstance(category, str) and 1 <= len(category.strip()) <= 100
        assert isinstance(organizer, str) and 1 <= len(organizer.strip()) <= 100

        starts_at = datetime.fromisoformat(payload["starts_at"])
        ends_at = datetime.fromisoformat(payload["ends_at"])
        assert starts_at.tzinfo is not None and ends_at.tzinfo is not None
        assert ends_at > starts_at
        parsed_starts[key] = starts_at
        parsed_ends[key] = ends_at

        assert capacity is None or (isinstance(capacity, int) and capacity > 0)
        assert location is None or (
            isinstance(location, str)
            and len(location.strip()) > 0
            and len(location) <= 2048
        )
        assert image_url is None or (
            isinstance(image_url, str)
            and len(image_url) <= 2048
            and re.match(r"^https://\S+$", image_url) is not None
        )

    assert parsed_starts["upcoming"] > now
    assert parsed_starts["one_seat"] > now
    assert parsed_starts["full"] > now
    assert parsed_ends["ended"] < now
    assert parsed_starts["upcoming"] < parsed_starts["one_seat"] < parsed_starts["full"]
    assert payloads["one_seat"]["capacity"] == 1
    assert payloads["full"]["capacity"] == 1
    assert payloads["upcoming"]["capacity"] > 1


def test_sanitized_subprocess_env_blocks_dotenv_reload_of_admin_key(
    tmp_path: Path,
) -> None:
    fake_dotenv = tmp_path / ".env"
    fake_dotenv.write_text(
        "TEST_ADMIN_SERVICE_ROLE_KEY=test-reloaded-admin-placeholder\n"
        "SUPABASE_SERVICE_ROLE_KEY=test-reloaded-service-placeholder\n"
        "SUPABASE_URL=https://dotenv.supabase.co\n",
        encoding="utf-8",
    )

    base_env = dict(os.environ)
    base_env["TEST_ADMIN_SERVICE_ROLE_KEY"] = TEST_ADMIN_KEY
    base_env["SUPABASE_SERVICE_ROLE_KEY"] = "test-parent-service-placeholder"
    base_env["SUPABASE_URL"] = TEST_SUPABASE_URL
    base_env["SUPABASE_PUBLISHABLE_KEY"] = TEST_PUBLISHABLE_KEY

    child_env = harness.build_sanitized_subprocess_env(
        base_env,
        full_session_id="11111111-1111-1111-1111-111111111111",
        ended_session_id="22222222-2222-2222-2222-222222222222",
        one_seat_session_id="33333333-3333-3333-3333-333333333333",
    )

    probe_code = (
        "import json, os; "
        "from dotenv import load_dotenv; "
        f"load_dotenv(dotenv_path={str(fake_dotenv)!r}, override=False); "
        "print(json.dumps({"
        "'admin': os.environ.get('TEST_ADMIN_SERVICE_ROLE_KEY'), "
        "'supa_sr': os.environ.get('SUPABASE_SERVICE_ROLE_KEY'), "
        "'url': os.environ.get('SUPABASE_URL'), "
        "'full': os.environ.get('TEST_FULL_SESSION_ID'), "
        "'ended': os.environ.get('TEST_ENDED_SESSION_ID'), "
        "'one_seat': os.environ.get('TEST_ONE_SEAT_SESSION_ID')"
        "}))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", probe_code],
        env=child_env,
        capture_output=True,
        text=True,
        check=True,
    )
    observed = json.loads(proc.stdout)

    assert observed["admin"] == ""
    assert observed["supa_sr"] == ""
    assert observed["url"] == TEST_SUPABASE_URL
    assert observed["full"] == "11111111-1111-1111-1111-111111111111"
    assert observed["ended"] == "22222222-2222-2222-2222-222222222222"
    assert observed["one_seat"] == "33333333-3333-3333-3333-333333333333"
