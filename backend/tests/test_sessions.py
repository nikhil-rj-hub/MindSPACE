import json
from typing import Callable, List, Optional

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import supabase_session

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"
VERIFIED_USER_ID = "11111111-1111-1111-1111-111111111111"
OTHER_USER_ID = "99999999-9999-9999-9999-999999999999"
TEST_TOKEN = "valid-user-jwt-token"
AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}
SESSION_ID = "12121212-1212-1212-1212-121212121212"
SESSION_ID_2 = "34343434-3434-3434-3434-343434343434"
REG_ID = "56565656-5656-5656-5656-565656565656"


@pytest.fixture(autouse=True)
def configure_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", TEST_SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", TEST_PUBLISHABLE_KEY)


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


def _mock_supabase(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> List[httpx.Request]:
    captured: List[httpx.Request] = []

    def _wrapped(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return handler(request)

    transport = httpx.MockTransport(_wrapped)
    real_async_client = httpx.AsyncClient

    def _client_factory(*args, **kwargs):
        kwargs["transport"] = transport
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(supabase_session.httpx, "AsyncClient", _client_factory)
    return captured


def _verified_auth_response() -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "id": VERIFIED_USER_ID,
            "email": "tester@example.com",
            "email_confirmed_at": "2026-12-24T12:00:00Z",
            "user_metadata": {"display_name": "Tester"},
        },
    )


def _session_row(
    *,
    session_id: str = SESSION_ID,
    title: str = "Mindfulness Workshop",
    category: str = "Mindfulness",
    capacity: Optional[int] = 20,
) -> dict:
    return {
        "id": session_id,
        "title": title,
        "description": "Guided breathing and mindfulness techniques.",
        "category": category,
        "starts_at": "2026-12-30T10:00:00+00:00",
        "ends_at": "2026-12-30T11:30:00+00:00",
        "organizer_name": "Dr. Ananya",
        "location": "Zoom",
        "image_url": None,
        "capacity": capacity,
        "created_at": "2026-12-28T08:00:00+00:00",
    }


def _reg_row(
    *,
    reg_id: str = REG_ID,
    session_id: str = SESSION_ID,
) -> dict:
    return {
        "id": reg_id,
        "session_id": session_id,
        "registered_at": "2026-12-29T09:00:00+00:00",
    }


def _routing_handler(
    *,
    sessions_handler: Optional[Callable[[httpx.Request], httpx.Response]] = None,
    regs_handler: Optional[Callable[[httpx.Request], httpx.Response]] = None,
) -> Callable[[httpx.Request], httpx.Response]:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/sessions" and sessions_handler is not None:
            return sessions_handler(req)
        if req.url.path == "/rest/v1/session_registrations" and regs_handler is not None:
            return regs_handler(req)
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    return _handler


def _assert_user_credentials(req: httpx.Request) -> None:
    assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert req.headers["apikey"] == TEST_PUBLISHABLE_KEY


# --------------------------------------------------------------------------- #
# List & Retrieve Sessions
# --------------------------------------------------------------------------- #
def test_list_sessions_batched_registration_status_no_n_plus_1(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = [
        _session_row(session_id=SESSION_ID, title="Morning Yoga", category="Yoga"),
        _session_row(
            session_id=SESSION_ID_2,
            title="Evening Meditation",
            category="Meditation",
            capacity=None,
        ),
    ]
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            sessions_handler=lambda req: httpx.Response(200, json=rows),
            regs_handler=lambda req: httpx.Response(
                200, json=[{"session_id": SESSION_ID}]
            ),
        ),
    )

    res = client.get("/v1/sessions?limit=10&offset=5&category=Yoga&upcoming_only=true", headers=AUTH)

    assert res.status_code == 200
    data = res.json()
    assert len(data) == 2
    assert data[0]["id"] == SESSION_ID
    assert data[0]["registered_by_me"] is True
    assert data[1]["id"] == SESSION_ID_2
    assert data[1]["registered_by_me"] is False
    assert data[1]["capacity"] is None

    session_reqs = [r for r in captured if r.url.path == "/rest/v1/sessions"]
    reg_reqs = [r for r in captured if r.url.path == "/rest/v1/session_registrations"]
    assert len(session_reqs) == 1
    assert len(reg_reqs) == 1

    params = session_reqs[0].url.params
    assert params["order"] == "starts_at.asc,id.asc"
    assert params["limit"] == "10"
    assert params["offset"] == "5"
    assert params["category"] == "eq.Yoga"
    assert params["ends_at"].startswith("gt.")
    _assert_user_credentials(session_reqs[0])

    reg_params = reg_reqs[0].url.params
    assert reg_params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert reg_params["session_id"] == f"in.({SESSION_ID},{SESSION_ID_2})"
    _assert_user_credentials(reg_reqs[0])


def test_list_sessions_empty_skips_registrations_query(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(sessions_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.get("/v1/sessions", headers=AUTH)
    assert res.status_code == 200
    assert res.json() == []
    assert [r for r in captured if r.url.path == "/rest/v1/session_registrations"] == []


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "offset=-1", "limit=abc"])
def test_list_sessions_invalid_pagination_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, query: str
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.get(f"/v1/sessions?{query}", headers=AUTH)
    assert res.status_code == 422


def test_get_session_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            sessions_handler=lambda req: httpx.Response(200, json=[_session_row()]),
            regs_handler=lambda req: httpx.Response(
                200, json=[{"session_id": SESSION_ID}]
            ),
        ),
    )

    res = client.get(f"/v1/sessions/{SESSION_ID}", headers=AUTH)
    assert res.status_code == 200
    body = res.json()
    assert body["id"] == SESSION_ID
    assert body["registered_by_me"] is True


def test_get_session_not_found(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(sessions_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.get(f"/v1/sessions/{SESSION_ID}", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Session not found."}


def test_session_write_endpoints_not_exposed_due_to_readonly_rls(
    client: TestClient,
) -> None:
    # sessions table grants SELECT only to authenticated users; no write routes exist.
    assert client.post("/v1/sessions", headers=AUTH, json={}).status_code == 405
    assert client.patch(f"/v1/sessions/{SESSION_ID}", headers=AUTH, json={}).status_code == 405
    assert client.delete(f"/v1/sessions/{SESSION_ID}", headers=AUTH).status_code == 405


# --------------------------------------------------------------------------- #
# My Registrations
# --------------------------------------------------------------------------- #
def test_list_my_registrations_scoped_to_verified_user(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(200, json=[_reg_row()])
        ),
    )

    res = client.get(
        f"/v1/sessions/registrations/me?user_id={OTHER_USER_ID}&limit=20&offset=0",
        headers=AUTH,
    )

    assert res.status_code == 200
    assert res.json() == [_reg_row()]
    reg_req = [r for r in captured if r.url.path == "/rest/v1/session_registrations"][0]
    assert reg_req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert reg_req.url.params["order"] == "registered_at.desc,id.desc"
    _assert_user_credentials(reg_req)


# --------------------------------------------------------------------------- #
# Register & Unregister
# --------------------------------------------------------------------------- #
def test_register_for_session_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(201, json=[_reg_row()])
        ),
    )

    res = client.post(
        f"/v1/sessions/{SESSION_ID}/register?user_id={OTHER_USER_ID}",
        headers=AUTH,
    )

    assert res.status_code == 201
    assert res.json() == _reg_row()
    assert TEST_TOKEN not in res.text
    assert TEST_PUBLISHABLE_KEY not in res.text

    reg_req = [r for r in captured if r.url.path == "/rest/v1/session_registrations"][0]
    assert reg_req.method == "POST"
    _assert_user_credentials(reg_req)
    assert reg_req.headers["prefer"] == "return=representation"
    assert json.loads(reg_req.content) == {
        "session_id": SESSION_ID,
        "user_id": VERIFIED_USER_ID,
    }


def test_register_duplicate_returns_409(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(
                409,
                json={
                    "code": "23505",
                    "message": 'duplicate key violates "session_registrations_unique_user_session"',
                },
            )
        ),
    )

    res = client.post(f"/v1/sessions/{SESSION_ID}/register", headers=AUTH)
    assert res.status_code == 409
    assert res.json() == {"detail": "You are already registered for this session."}
    assert "23505" not in res.text


def test_register_full_session_returns_409(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(
                400,
                json={"code": "P0001", "message": "Session is full"},
            )
        ),
    )

    res = client.post(f"/v1/sessions/{SESSION_ID}/register", headers=AUTH)
    assert res.status_code == 409
    assert res.json() == {"detail": "This session is full."}
    assert "P0001" not in res.text


def test_register_ended_session_returns_400(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(
                400,
                json={"code": "P0001", "message": "Session has already ended"},
            )
        ),
    )

    res = client.post(f"/v1/sessions/{SESSION_ID}/register", headers=AUTH)
    assert res.status_code == 400
    assert res.json() == {"detail": "This session has already ended."}
    assert "P0001" not in res.text


def test_register_missing_session_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(
                409,
                json={
                    "code": "23503",
                    "message": 'violates foreign key constraint "session_registrations_session_id_fkey"',
                },
            )
        ),
    )

    res = client.post(f"/v1/sessions/{SESSION_ID}/register", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Session not found."}
    assert "23503" not in res.text


def test_unregister_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(200, json=[{"id": REG_ID}])
        ),
    )

    res = client.delete(
        f"/v1/sessions/{SESSION_ID}/register?user_id={OTHER_USER_ID}",
        headers=AUTH,
    )

    assert res.status_code == 204
    assert res.content == b""
    reg_req = [r for r in captured if r.url.path == "/rest/v1/session_registrations"][0]
    assert reg_req.method == "DELETE"
    _assert_user_credentials(reg_req)
    assert reg_req.url.params["session_id"] == f"eq.{SESSION_ID}"
    assert reg_req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


def test_unregister_missing_registration_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(regs_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.delete(f"/v1/sessions/{SESSION_ID}/register", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Registration not found."}


# --------------------------------------------------------------------------- #
# Auth, invalid UUIDs, malformed responses, upstream errors
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "method,path",
    [
        ("get", "/v1/sessions"),
        ("get", "/v1/sessions/registrations/me"),
        ("get", f"/v1/sessions/{SESSION_ID}"),
        ("post", f"/v1/sessions/{SESSION_ID}/register"),
        ("delete", f"/v1/sessions/{SESSION_ID}/register"),
    ],
)
def test_missing_auth_returns_401(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = getattr(client, method)(path)
    assert res.status_code == 401
    assert captured == []


@pytest.mark.parametrize(
    "method,path",
    [
        ("get", "/v1/sessions"),
        ("get", "/v1/sessions/registrations/me"),
        ("get", f"/v1/sessions/{SESSION_ID}"),
        ("post", f"/v1/sessions/{SESSION_ID}/register"),
        ("delete", f"/v1/sessions/{SESSION_ID}/register"),
    ],
)
def test_invalid_auth_returns_401_without_db_call(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(401, json={"error_code": "bad_jwt"}),
    )
    res = getattr(client, method)(
        path, headers={"Authorization": "Bearer expired-token"}
    )
    assert res.status_code == 401
    assert [r for r in captured if r.url.path.startswith("/rest/v1/")] == []


@pytest.mark.parametrize(
    "method,path",
    [
        ("get", "/v1/sessions/not-a-uuid"),
        ("post", "/v1/sessions/not-a-uuid/register"),
        ("delete", "/v1/sessions/not-a-uuid/register"),
    ],
)
def test_invalid_uuid_rejected(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = getattr(client, method)(path, headers=AUTH)
    assert res.status_code == 422
    assert [r for r in captured if r.url.path.startswith("/rest/v1/")] == []


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"not": "a list"},
        [{"id": SESSION_ID, "title": "missing required fields"}],
    ],
)
def test_list_sessions_malformed_payload_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, bad_payload
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            sessions_handler=lambda req: httpx.Response(200, json=bad_payload),
            regs_handler=lambda req: httpx.Response(200, json=[]),
        ),
    )
    res = client.get("/v1/sessions", headers=AUTH)
    assert res.status_code == 502
    assert res.json() == {"detail": "Unexpected response from sessions service."}


def test_rls_403_returns_safe_403(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            regs_handler=lambda req: httpx.Response(
                403, json={"code": "42501", "message": "violates row-level security"}
            )
        ),
    )
    res = client.post(f"/v1/sessions/{SESSION_ID}/register", headers=AUTH)
    assert res.status_code == 403
    assert "42501" not in res.text and "row-level" not in res.text


def test_supabase_500_returns_safe_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            sessions_handler=lambda req: httpx.Response(
                500, text="Internal Postgres crash"
            )
        ),
    )
    res = client.get("/v1/sessions", headers=AUTH)
    assert res.status_code == 502
    assert res.json() == {"detail": "Sessions service is currently unavailable."}
    assert "Postgres" not in res.text


@pytest.mark.parametrize(
    "exc",
    [
        httpx.ConnectTimeout("timed out"),
        httpx.ReadTimeout("timed out"),
        httpx.ConnectError("connection refused"),
    ],
)
def test_supabase_timeout_or_network_error_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, exc: Exception
) -> None:
    def _fail(req: httpx.Request) -> httpx.Response:
        raise exc

    _mock_supabase(monkeypatch, _routing_handler(sessions_handler=_fail))
    res = client.get("/v1/sessions", headers=AUTH)
    assert res.status_code == 503
    assert res.json() == {"detail": "Sessions service is currently unavailable."}


def test_sessions_missing_env_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    res = client.get("/v1/sessions", headers=AUTH)
    assert res.status_code == 503
