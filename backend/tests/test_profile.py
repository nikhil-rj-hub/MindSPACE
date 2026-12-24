import json
from typing import Callable, List

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import supabase_auth, supabase_profile

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"
VERIFIED_USER_ID = "11111111-1111-1111-1111-111111111111"
TEST_TOKEN = "valid-user-jwt-token"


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

    monkeypatch.setattr(supabase_auth.httpx, "AsyncClient", _client_factory)
    monkeypatch.setattr(supabase_profile.httpx, "AsyncClient", _client_factory)
    return captured


def _verified_auth_response() -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "id": VERIFIED_USER_ID,
            "email": "maya@example.com",
            "email_confirmed_at": "2026-12-24T12:00:00Z",
            "user_metadata": {"display_name": "Maya"},
        },
    )


def _sample_profile_row(
    *,
    user_id: str = VERIFIED_USER_ID,
    username: str = "maya.sharma",
    display_name: str = "Maya Sharma",
) -> dict:
    return {
        "id": user_id,
        "username": username,
        "display_name": display_name,
        "avatar_url": None,
        "bio": None,
        "tags": [],
        "created_at": "2026-12-24T12:30:00Z",
        "updated_at": "2026-12-24T12:30:00Z",
    }


def test_create_profile_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/profiles" and req.method == "POST":
            return httpx.Response(201, json=[_sample_profile_row()])
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    captured = _mock_supabase(monkeypatch, _handler)

    res = client.post(
        "/v1/profile",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        json={"username": "  maya.sharma  ", "display_name": "  Maya Sharma  "},
    )

    assert res.status_code == 201
    assert res.json() == _sample_profile_row()
    assert TEST_PUBLISHABLE_KEY not in res.text

    assert len(captured) == 2
    auth_req, profile_req = captured
    assert auth_req.method == "GET"
    assert str(auth_req.url) == f"{TEST_SUPABASE_URL}/auth/v1/user"
    assert auth_req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert auth_req.headers["apikey"] == TEST_PUBLISHABLE_KEY

    assert profile_req.method == "POST"
    assert str(profile_req.url) == f"{TEST_SUPABASE_URL}/rest/v1/profiles"
    assert profile_req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert profile_req.headers["apikey"] == TEST_PUBLISHABLE_KEY
    assert profile_req.headers["prefer"] == "return=representation"
    sent_body = json.loads(profile_req.content.decode("utf-8"))
    assert sent_body == {
        "id": VERIFIED_USER_ID,
        "username": "maya.sharma",
        "display_name": "Maya Sharma",
    }


def test_create_profile_ignores_client_supplied_user_id(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/profiles" and req.method == "POST":
            return httpx.Response(201, json=[_sample_profile_row()])
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    captured = _mock_supabase(monkeypatch, _handler)

    res = client.post(
        "/v1/profile",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        json={
            "id": "99999999-9999-9999-9999-999999999999",
            "user_id": "99999999-9999-9999-9999-999999999999",
            "username": "maya.sharma",
            "display_name": "Maya Sharma",
        },
    )

    assert res.status_code == 201
    profile_req = captured[1]
    sent_body = json.loads(profile_req.content.decode("utf-8"))
    assert sent_body["id"] == VERIFIED_USER_ID
    assert "user_id" not in sent_body


@pytest.mark.parametrize(
    "bad_username",
    [
        "ab",
        "a" * 31,
        "maya sharma",
        "maya-sharma",
        "maya@sharma",
        "   ",
    ],
)
def test_create_profile_invalid_username_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, bad_username: str
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post(
        "/v1/profile",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        json={"username": bad_username, "display_name": "Maya"},
    )
    assert res.status_code == 422


def test_create_profile_blank_display_name_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post(
        "/v1/profile",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        json={"username": "maya_1", "display_name": "    "},
    )
    assert res.status_code == 422


def test_create_profile_duplicate_username_returns_409(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/profiles" and req.method == "POST":
            return httpx.Response(
                409,
                json={
                    "code": "23505",
                    "message": 'duplicate key value violates unique constraint "profiles_username_lower_key"',
                    "details": "Key (lower(username))=(maya.sharma) already exists.",
                },
            )
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    _mock_supabase(monkeypatch, _handler)

    res = client.post(
        "/v1/profile",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        json={"username": "Maya.Sharma", "display_name": "Maya Sharma"},
    )

    assert res.status_code == 409
    assert res.json() == {"detail": "Username is already taken."}
    assert "profiles_username_lower_key" not in res.text
    assert "23505" not in res.text


def test_create_profile_duplicate_user_profile_returns_409(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/profiles" and req.method == "POST":
            return httpx.Response(
                409,
                json={
                    "code": "23505",
                    "message": 'duplicate key value violates unique constraint "profiles_pkey"',
                    "details": f"Key (id)=({VERIFIED_USER_ID}) already exists.",
                },
            )
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    _mock_supabase(monkeypatch, _handler)

    res = client.post(
        "/v1/profile",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        json={"username": "maya_new", "display_name": "Maya Sharma"},
    )

    assert res.status_code == 409
    assert res.json() == {"detail": "Profile already exists for this user."}
    assert "profiles_pkey" not in res.text


def test_create_profile_missing_bearer_token(client: TestClient) -> None:
    res = client.post(
        "/v1/profile",
        json={"username": "maya_1", "display_name": "Maya"},
    )
    assert res.status_code == 401


def test_create_profile_invalid_bearer_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(401, json={"error_code": "bad_jwt"}),
    )

    res = client.post(
        "/v1/profile",
        headers={"Authorization": "Bearer expired-token"},
        json={"username": "maya_1", "display_name": "Maya"},
    )
    assert res.status_code == 401
    assert res.json() == {"detail": "Invalid or expired access token."}


def test_get_my_profile_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/profiles" and req.method == "GET":
            return httpx.Response(200, json=[_sample_profile_row()])
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    captured = _mock_supabase(monkeypatch, _handler)

    res = client.get(
        "/v1/profile/me?id=99999999-9999-9999-9999-999999999999",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
    )

    assert res.status_code == 200
    assert res.json() == _sample_profile_row()

    assert len(captured) == 2
    profile_req = captured[1]
    assert profile_req.method == "GET"
    assert profile_req.url.path == "/rest/v1/profiles"
    assert profile_req.url.params["id"] == f"eq.{VERIFIED_USER_ID}"
    assert profile_req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert profile_req.headers["apikey"] == TEST_PUBLISHABLE_KEY


def test_get_my_profile_not_found_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/profiles" and req.method == "GET":
            return httpx.Response(200, json=[])
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    _mock_supabase(monkeypatch, _handler)

    res = client.get(
        "/v1/profile/me",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
    )

    assert res.status_code == 404
    assert res.json() == {"detail": "Profile not found."}


def test_get_my_profile_missing_token_returns_401(client: TestClient) -> None:
    res = client.get("/v1/profile/me")
    assert res.status_code == 401


def test_profile_supabase_network_failure_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        raise httpx.ConnectError("connection refused", request=req)

    _mock_supabase(monkeypatch, _handler)

    res = client.get(
        "/v1/profile/me",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
    )
    assert res.status_code == 503
    assert res.json() == {"detail": "Profile service is currently unavailable."}


def test_profile_supabase_server_error_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        return httpx.Response(500, text="Internal Postgres pool crash")

    _mock_supabase(monkeypatch, _handler)

    res = client.post(
        "/v1/profile",
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        json={"username": "maya_1", "display_name": "Maya"},
    )
    assert res.status_code == 502
    assert res.json() == {"detail": "Profile service is currently unavailable."}
    assert "Postgres" not in res.text
