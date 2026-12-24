import json
from typing import Callable, List

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import supabase_auth

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"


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
    return captured


def test_health_and_root_still_work(client: TestClient) -> None:
    root_res = client.get("/")
    assert root_res.status_code == 200
    assert root_res.json()["status"] == "running"

    health_res = client.get("/health")
    assert health_res.status_code == 200
    assert health_res.json() == {
        "status": "healthy",
        "application": "MindSpace",
        "version": "1.0.0",
    }


def test_signup_success_with_session(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            200,
            json={
                "access_token": "jwt-access-123",
                "refresh_token": "jwt-refresh-456",
                "token_type": "bearer",
                "expires_in": 3600,
                "user": {
                    "id": "11111111-1111-1111-1111-111111111111",
                    "email": "maya@example.com",
                    "email_confirmed_at": "2026-12-24T12:00:00Z",
                    "user_metadata": {"display_name": "Maya"},
                },
            },
        ),
    )

    res = client.post(
        "/v1/auth/signup",
        json={
            "email": "Maya@Example.com",
            "password": "StrongPassword123!",
            "display_name": "Maya",
        },
    )

    assert res.status_code == 201
    body = res.json()
    assert body["email_confirmation_required"] is False
    assert body["user"] == {
        "id": "11111111-1111-1111-1111-111111111111",
        "email": "maya@example.com",
        "display_name": "Maya",
        "email_confirmed": True,
    }
    assert body["session"] == {
        "access_token": "jwt-access-123",
        "refresh_token": "jwt-refresh-456",
        "token_type": "bearer",
        "expires_in": 3600,
    }
    assert "StrongPassword123!" not in res.text
    assert TEST_PUBLISHABLE_KEY not in res.text

    assert len(captured) == 1
    req = captured[0]
    assert req.method == "POST"
    assert str(req.url) == f"{TEST_SUPABASE_URL}/auth/v1/signup"
    assert req.headers["apikey"] == TEST_PUBLISHABLE_KEY
    assert "authorization" not in req.headers
    sent = json.loads(req.content.decode("utf-8"))
    assert sent == {
        "email": "maya@example.com",
        "password": "StrongPassword123!",
        "data": {"display_name": "Maya"},
    }


def test_signup_email_confirmation_required(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            200,
            json={
                "id": "22222222-2222-2222-2222-222222222222",
                "email": "pending@example.com",
                "email_confirmed_at": None,
                "user_metadata": {"display_name": "Pending User"},
            },
        ),
    )

    res = client.post(
        "/v1/auth/signup",
        json={
            "email": "pending@example.com",
            "password": "StrongPassword123!",
            "display_name": "Pending User",
        },
    )

    assert res.status_code == 201
    body = res.json()
    assert body["email_confirmation_required"] is True
    assert body["session"] is None
    assert body["user"] == {
        "id": "22222222-2222-2222-2222-222222222222",
        "email": "pending@example.com",
        "display_name": "Pending User",
        "email_confirmed": False,
    }
    assert "check your email to confirm" in body["message"].lower()


def test_signup_duplicate_email_returns_409(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            422,
            json={
                "error_code": "user_already_exists",
                "msg": "User already registered (internal stack details)",
            },
        ),
    )

    res = client.post(
        "/v1/auth/signup",
        json={
            "email": "maya@example.com",
            "password": "StrongPassword123!",
            "display_name": "Maya",
        },
    )

    assert res.status_code == 409
    assert res.json() == {"detail": "An account with this email already exists."}
    assert "internal stack details" not in res.text


def test_signup_validation_errors(client: TestClient) -> None:
    res = client.post(
        "/v1/auth/signup",
        json={"email": "not-an-email", "password": "short", "display_name": "   "},
    )
    assert res.status_code == 422


def test_login_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            200,
            json={
                "access_token": "jwt-login-access",
                "refresh_token": "jwt-login-refresh",
                "token_type": "bearer",
                "expires_in": 3600,
                "user": {
                    "id": "11111111-1111-1111-1111-111111111111",
                    "email": "maya@example.com",
                    "email_confirmed_at": "2026-12-24T12:00:00Z",
                    "user_metadata": {"display_name": "Maya"},
                },
            },
        ),
    )

    res = client.post(
        "/v1/auth/login",
        json={"email": "maya@example.com", "password": "StrongPassword123!"},
    )

    assert res.status_code == 200
    body = res.json()
    assert body["user"]["id"] == "11111111-1111-1111-1111-111111111111"
    assert body["session"]["access_token"] == "jwt-login-access"
    assert "StrongPassword123!" not in res.text

    assert len(captured) == 1
    req = captured[0]
    assert req.method == "POST"
    assert str(req.url) == f"{TEST_SUPABASE_URL}/auth/v1/token?grant_type=password"
    assert req.headers["apikey"] == TEST_PUBLISHABLE_KEY


def test_login_invalid_credentials(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            400,
            json={
                "error": "invalid_grant",
                "error_description": "Invalid login credentials (internal GoTrue trace)",
            },
        ),
    )

    res = client.post(
        "/v1/auth/login",
        json={"email": "maya@example.com", "password": "wrong-password"},
    )

    assert res.status_code == 401
    assert res.json() == {"detail": "Invalid email or password."}
    assert "GoTrue" not in res.text


def test_login_email_not_confirmed(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            400,
            json={
                "error_code": "email_not_confirmed",
                "msg": "Email not confirmed",
            },
        ),
    )

    res = client.post(
        "/v1/auth/login",
        json={"email": "pending@example.com", "password": "StrongPassword123!"},
    )

    assert res.status_code == 403
    assert res.json() == {
        "detail": "Please confirm your email address before signing in."
    }


def test_me_valid_bearer_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            200,
            json={
                "id": "11111111-1111-1111-1111-111111111111",
                "email": "maya@example.com",
                "email_confirmed_at": "2026-12-24T12:00:00Z",
                "user_metadata": {"display_name": "Maya"},
            },
        ),
    )

    res = client.get(
        "/v1/auth/me",
        headers={"Authorization": "Bearer valid-access-token"},
    )

    assert res.status_code == 200
    assert res.json() == {
        "id": "11111111-1111-1111-1111-111111111111",
        "email": "maya@example.com",
        "display_name": "Maya",
        "email_confirmed": True,
    }

    assert len(captured) == 1
    req = captured[0]
    assert req.method == "GET"
    assert str(req.url) == f"{TEST_SUPABASE_URL}/auth/v1/user"
    assert req.headers["apikey"] == TEST_PUBLISHABLE_KEY
    assert req.headers["authorization"] == "Bearer valid-access-token"


def test_me_missing_bearer_token(client: TestClient) -> None:
    res = client.get("/v1/auth/me")
    assert res.status_code == 401
    assert res.json() == {"detail": "Missing or invalid Authorization header."}


def test_me_malformed_authorization_header(client: TestClient) -> None:
    res = client.get("/v1/auth/me", headers={"Authorization": "Basic abc123"})
    assert res.status_code == 401
    assert res.json() == {"detail": "Missing or invalid Authorization header."}


def test_me_invalid_or_expired_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(
            401,
            json={"error_code": "bad_jwt", "msg": "invalid JWT: token is expired"},
        ),
    )

    res = client.get(
        "/v1/auth/me",
        headers={"Authorization": "Bearer expired-token"},
    )

    assert res.status_code == 401
    assert res.json() == {"detail": "Invalid or expired access token."}
    assert "bad_jwt" not in res.text


def test_supabase_upstream_500_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(500, text="Internal Postgres connection pool error"),
    )

    res = client.post(
        "/v1/auth/login",
        json={"email": "maya@example.com", "password": "StrongPassword123!"},
    )

    assert res.status_code == 502
    assert res.json() == {"detail": "Authentication service is currently unavailable."}
    assert "Postgres" not in res.text


def test_supabase_network_failure_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _raise_connect_error(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    _mock_supabase(monkeypatch, _raise_connect_error)

    res = client.get(
        "/v1/auth/me",
        headers={"Authorization": "Bearer any-token"},
    )

    assert res.status_code == 503
    assert res.json() == {"detail": "Authentication service is currently unavailable."}


def test_missing_supabase_env_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)

    res = client.post(
        "/v1/auth/login",
        json={"email": "maya@example.com", "password": "StrongPassword123!"},
    )

    assert res.status_code == 503
    assert res.json() == {"detail": "Authentication service is not configured."}
