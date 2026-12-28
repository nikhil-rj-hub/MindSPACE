import json
from typing import Callable, List

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import supabase_journal

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"
VERIFIED_USER_ID = "11111111-1111-1111-1111-111111111111"
OTHER_USER_ID = "99999999-9999-9999-9999-999999999999"
TEST_TOKEN = "valid-user-jwt-token"
AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}
ENTRY_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc"
OTHER_ENTRY_ID = "dddddddd-dddd-dddd-dddd-dddddddddddd"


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

    monkeypatch.setattr(supabase_journal.httpx, "AsyncClient", _client_factory)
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


def _row(
    *,
    entry_id: str = ENTRY_ID,
    title="Sample Title",
    content: str = "Synthetic test entry body.",
    mood="calm",
    tags=None,
    entry_date: str = "2026-12-28",
    created_at: str = "2026-12-28T10:00:00+00:00",
    updated_at: str = "2026-12-28T10:00:00+00:00",
) -> dict:
    return {
        "id": entry_id,
        "title": title,
        "content": content,
        "mood": mood,
        "tags": [] if tags is None else tags,
        "entry_date": entry_date,
        "created_at": created_at,
        "updated_at": updated_at,
    }


def _routing_handler(
    journal_response: Callable[[httpx.Request], httpx.Response],
) -> Callable[[httpx.Request], httpx.Response]:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/journal_entries":
            return journal_response(req)
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    return _handler


def _journal_requests(captured: List[httpx.Request]) -> List[httpx.Request]:
    return [r for r in captured if r.url.path == "/rest/v1/journal_entries"]


def _assert_user_credentials(req: httpx.Request) -> None:
    assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert req.headers["apikey"] == TEST_PUBLISHABLE_KEY


# --------------------------------------------------------------------------- #
# Create
# --------------------------------------------------------------------------- #
def test_create_journal_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    expected = _row(tags=["gratitude", "focus"])
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[expected])),
    )

    res = client.post(
        "/v1/journal",
        headers=AUTH,
        json={
            "title": "  Sample Title  ",
            "content": "Synthetic test entry body.",
            "mood": "calm",
            "tags": ["  gratitude ", "focus"],
            "entry_date": "2026-12-28",
        },
    )

    assert res.status_code == 201
    assert res.json() == expected
    assert TEST_PUBLISHABLE_KEY not in res.text
    assert TEST_TOKEN not in res.text

    (req,) = _journal_requests(captured)
    assert req.method == "POST"
    _assert_user_credentials(req)
    assert req.headers["prefer"] == "return=representation"
    assert json.loads(req.content) == {
        "title": "Sample Title",
        "content": "Synthetic test entry body.",
        "mood": "calm",
        "tags": ["gratitude", "focus"],
        "entry_date": "2026-12-28",
        "user_id": VERIFIED_USER_ID,
    }


def test_create_journal_minimal_body(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    expected = _row(title=None, mood=None, tags=[])
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[expected])),
    )

    res = client.post(
        "/v1/journal",
        headers=AUTH,
        json={"content": "Line 1\nLine 2"},
    )

    assert res.status_code == 201
    sent = json.loads(_journal_requests(captured)[0].content)
    assert sent == {
        "content": "Line 1\nLine 2",
        "tags": [],
        "user_id": VERIFIED_USER_ID,
    }


def test_create_journal_ignores_client_supplied_user_id(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[_row()])),
    )

    res = client.post(
        f"/v1/journal?user_id={OTHER_USER_ID}",
        headers=AUTH,
        json={
            "content": "Synthetic body.",
            "user_id": OTHER_USER_ID,
            "id": OTHER_ENTRY_ID,
        },
    )

    assert res.status_code == 201
    sent = json.loads(_journal_requests(captured)[0].content)
    assert sent["user_id"] == VERIFIED_USER_ID
    assert "id" not in sent


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"content": ""},
        {"content": "   \n\t  "},
        {"content": "x" * 20001},
        {"content": "ok", "title": "t" * 201},
        {"content": "ok", "mood": "ecstatic"},
        {"content": "ok", "tags": None},
        {"content": "ok", "tags": [""]},
        {"content": "ok", "tags": ["   "]},
        {"content": "ok", "tags": ["t" * 31]},
        {"content": "ok", "tags": [f"tag{i}" for i in range(21)]},
        {"content": "ok", "tags": ["Calm", "calm"]},
        {"content": "ok", "entry_date": "not-a-date"},
    ],
)
def test_create_journal_validation_errors(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, body: dict
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post("/v1/journal", headers=AUTH, json=body)
    assert res.status_code == 422
    assert _journal_requests(captured) == []


def test_create_journal_database_constraint_returns_400(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(
                400,
                json={
                    "code": "23514",
                    "message": 'violates check constraint "journal_entries_content_length"',
                },
            )
        ),
    )
    res = client.post("/v1/journal", headers=AUTH, json={"content": "Synthetic body."})
    assert res.status_code == 400
    assert res.json() == {"detail": "Invalid journal entry data."}
    assert "23514" not in res.text and "journal_entries_content_length" not in res.text


def test_create_journal_rls_rejection_returns_403(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(
                403,
                json={
                    "code": "42501",
                    "message": 'new row violates row-level security policy for table "journal_entries"',
                },
            )
        ),
    )
    res = client.post("/v1/journal", headers=AUTH, json={"content": "Synthetic body."})
    assert res.status_code == 403
    assert "row-level" not in res.text and "42501" not in res.text


def test_create_journal_empty_representation_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[])),
    )
    res = client.post("/v1/journal", headers=AUTH, json={"content": "Synthetic body."})
    assert res.status_code == 502


# --------------------------------------------------------------------------- #
# List
# --------------------------------------------------------------------------- #
def test_list_journal_success_newest_first(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = [
        _row(entry_id=ENTRY_ID, entry_date="2026-12-28"),
        _row(entry_id=OTHER_ENTRY_ID, entry_date="2026-12-27"),
    ]
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=rows)),
    )

    res = client.get("/v1/journal", headers=AUTH)

    assert res.status_code == 200
    assert res.json() == rows

    (req,) = _journal_requests(captured)
    assert req.method == "GET"
    _assert_user_credentials(req)
    params = req.url.params
    assert params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert params["order"] == "entry_date.desc,created_at.desc,id.desc"
    assert params["limit"] == "50"
    assert params["offset"] == "0"


def test_list_journal_pagination_and_ignores_client_user_id(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )

    res = client.get(
        f"/v1/journal?limit=15&offset=30&user_id={OTHER_USER_ID}", headers=AUTH
    )

    assert res.status_code == 200
    assert res.json() == []
    params = _journal_requests(captured)[0].url.params
    assert params["limit"] == "15"
    assert params["offset"] == "30"
    assert params["user_id"] == f"eq.{VERIFIED_USER_ID}"


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "offset=-1", "limit=abc"])
def test_list_journal_invalid_pagination_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, query: str
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.get(f"/v1/journal?{query}", headers=AUTH)
    assert res.status_code == 422


def test_list_journal_malformed_payload_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json={"unexpected": True})),
    )
    res = client.get("/v1/journal", headers=AUTH)
    assert res.status_code == 502
    assert res.json() == {"detail": "Unexpected response from journal service."}


def test_list_journal_bad_row_shape_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[{"id": ENTRY_ID}])),
    )
    res = client.get("/v1/journal", headers=AUTH)
    assert res.status_code == 502


# --------------------------------------------------------------------------- #
# Retrieve
# --------------------------------------------------------------------------- #
def test_get_journal_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[_row()])),
    )

    res = client.get(f"/v1/journal/{ENTRY_ID}", headers=AUTH)

    assert res.status_code == 200
    assert res.json() == _row()
    (req,) = _journal_requests(captured)
    assert req.method == "GET"
    _assert_user_credentials(req)
    assert req.url.params["id"] == f"eq.{ENTRY_ID}"
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


def test_get_journal_not_found(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.get(f"/v1/journal/{ENTRY_ID}", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Journal entry not found."}


def test_get_other_users_journal_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _journal_response(req: httpx.Request) -> httpx.Response:
        if req.url.params["user_id"] == f"eq.{OTHER_USER_ID}":
            return httpx.Response(200, json=[_row(entry_id=OTHER_ENTRY_ID)])
        return httpx.Response(200, json=[])

    captured = _mock_supabase(monkeypatch, _routing_handler(_journal_response))

    res = client.get(
        f"/v1/journal/{OTHER_ENTRY_ID}?user_id={OTHER_USER_ID}", headers=AUTH
    )

    assert res.status_code == 404
    assert (
        _journal_requests(captured)[0].url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    )


@pytest.mark.parametrize("method", ["get", "patch", "delete"])
def test_invalid_uuid_path_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, method: str
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    kwargs = {"json": {"title": "Updated"}} if method == "patch" else {}
    res = getattr(client, method)("/v1/journal/not-a-uuid", headers=AUTH, **kwargs)
    assert res.status_code == 422
    assert _journal_requests(captured) == []


# --------------------------------------------------------------------------- #
# Update (PATCH)
# --------------------------------------------------------------------------- #
def test_update_journal_sends_only_supplied_fields(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    updated = _row(title="Updated Title", entry_date="2026-12-27")
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[updated])),
    )

    res = client.patch(
        f"/v1/journal/{ENTRY_ID}",
        headers=AUTH,
        json={
            "title": "  Updated Title  ",
            "entry_date": "2026-12-27",
            "user_id": OTHER_USER_ID,
            "id": OTHER_ENTRY_ID,
            "created_at": "2020-01-01T00:00:00Z",
        },
    )

    assert res.status_code == 200
    assert res.json()["title"] == "Updated Title"

    (req,) = _journal_requests(captured)
    assert req.method == "PATCH"
    _assert_user_credentials(req)
    assert req.headers["prefer"] == "return=representation"
    assert req.url.params["id"] == f"eq.{ENTRY_ID}"
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert json.loads(req.content) == {
        "title": "Updated Title",
        "entry_date": "2026-12-27",
    }


def test_update_journal_can_clear_optional_fields(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    cleared = _row(title=None, mood=None, tags=[])
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[cleared])),
    )

    res = client.patch(
        f"/v1/journal/{ENTRY_ID}",
        headers=AUTH,
        json={"title": "   ", "mood": None, "tags": []},
    )

    assert res.status_code == 200
    assert json.loads(_journal_requests(captured)[0].content) == {
        "title": None,
        "mood": None,
        "tags": [],
    }


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"user_id": OTHER_USER_ID},
        {"content": None},
        {"content": "   "},
        {"content": "x" * 20001},
        {"tags": None},
        {"tags": ["Calm", "calm"]},
        {"entry_date": None},
        {"mood": "invalid"},
        {"title": "t" * 201},
    ],
)
def test_update_journal_invalid_payloads_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, body: dict
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.patch(f"/v1/journal/{ENTRY_ID}", headers=AUTH, json=body)
    assert res.status_code == 422
    assert _journal_requests(captured) == []


def test_update_journal_not_found_or_other_user_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.patch(
        f"/v1/journal/{OTHER_ENTRY_ID}",
        headers=AUTH,
        json={"title": "Attempted overwrite", "user_id": OTHER_USER_ID},
    )
    assert res.status_code == 404
    req = _journal_requests(captured)[0]
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert "user_id" not in json.loads(req.content)


# --------------------------------------------------------------------------- #
# Delete
# --------------------------------------------------------------------------- #
def test_delete_journal_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[{"id": ENTRY_ID}])),
    )

    res = client.delete(f"/v1/journal/{ENTRY_ID}", headers=AUTH)

    assert res.status_code == 204
    assert res.content == b""
    (req,) = _journal_requests(captured)
    assert req.method == "DELETE"
    _assert_user_credentials(req)
    assert req.url.params["id"] == f"eq.{ENTRY_ID}"
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


def test_delete_journal_not_found_or_other_user_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.delete(
        f"/v1/journal/{OTHER_ENTRY_ID}?user_id={OTHER_USER_ID}", headers=AUTH
    )
    assert res.status_code == 404
    assert (
        _journal_requests(captured)[0].url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    )


# --------------------------------------------------------------------------- #
# Authentication
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("post", "/v1/journal", {"json": {"content": "Synthetic body."}}),
        ("get", "/v1/journal", {}),
        ("get", f"/v1/journal/{ENTRY_ID}", {}),
        ("patch", f"/v1/journal/{ENTRY_ID}", {"json": {"title": "Updated"}}),
        ("delete", f"/v1/journal/{ENTRY_ID}", {}),
    ],
)
def test_missing_authentication_returns_401(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    kwargs: dict,
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = getattr(client, method)(path, **kwargs)
    assert res.status_code == 401
    assert captured == []


@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("post", "/v1/journal", {"json": {"content": "Synthetic body."}}),
        ("get", "/v1/journal", {}),
        ("get", f"/v1/journal/{ENTRY_ID}", {}),
        ("patch", f"/v1/journal/{ENTRY_ID}", {"json": {"title": "Updated"}}),
        ("delete", f"/v1/journal/{ENTRY_ID}", {}),
    ],
)
def test_invalid_authentication_returns_401_without_touching_table(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    kwargs: dict,
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(401, json={"error_code": "bad_jwt"}),
    )
    res = getattr(client, method)(
        path, headers={"Authorization": "Bearer expired-token"}, **kwargs
    )
    assert res.status_code == 401
    assert res.json() == {"detail": "Invalid or expired access token."}
    assert _journal_requests(captured) == []


# --------------------------------------------------------------------------- #
# Supabase / PostgREST errors & timeouts
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("post", "/v1/journal", {"json": {"content": "Synthetic body."}}),
        ("get", "/v1/journal", {}),
        ("get", f"/v1/journal/{ENTRY_ID}", {}),
        ("patch", f"/v1/journal/{ENTRY_ID}", {"json": {"title": "Updated"}}),
        ("delete", f"/v1/journal/{ENTRY_ID}", {}),
    ],
)
def test_supabase_server_error_returns_safe_502(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    kwargs: dict,
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(500, text="Internal Postgres pool crash")
        ),
    )
    res = getattr(client, method)(path, headers=AUTH, **kwargs)
    assert res.status_code == 502
    assert res.json() == {"detail": "Journal service is currently unavailable."}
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
    def _journal_response(req: httpx.Request) -> httpx.Response:
        raise exc

    _mock_supabase(monkeypatch, _routing_handler(_journal_response))
    res = client.get("/v1/journal", headers=AUTH)
    assert res.status_code == 503
    assert res.json() == {"detail": "Journal service is currently unavailable."}
    assert TEST_TOKEN not in res.text and TEST_PUBLISHABLE_KEY not in res.text


def test_supabase_non_json_success_body_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, text="<html>error</html>")),
    )
    res = client.get(f"/v1/journal/{ENTRY_ID}", headers=AUTH)
    assert res.status_code == 502


def test_journal_service_missing_env_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    res = client.get("/v1/journal", headers=AUTH)
    assert res.status_code == 503
