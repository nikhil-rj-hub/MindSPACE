import json
from typing import Callable, List

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import supabase_mood

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"
VERIFIED_USER_ID = "11111111-1111-1111-1111-111111111111"
OTHER_USER_ID = "99999999-9999-9999-9999-999999999999"
TEST_TOKEN = "valid-user-jwt-token"
AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}
MOOD_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
OTHER_MOOD_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
ALL_MOODS = ["angry", "sad", "meh", "content", "calm", "tired", "happy", "loved"]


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

    # `httpx` is one shared module object, so this patches auth/profile/mood.
    monkeypatch.setattr(supabase_mood.httpx, "AsyncClient", _client_factory)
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
    mood_id: str = MOOD_ID,
    mood: str = "calm",
    intensity=5,
    notes="test note",
    recorded_at: str = "2026-12-28T10:00:00+00:00",
) -> dict:
    return {
        "id": mood_id,
        "mood": mood,
        "intensity": intensity,
        "notes": notes,
        "recorded_at": recorded_at,
    }


def _routing_handler(
    mood_response: Callable[[httpx.Request], httpx.Response],
) -> Callable[[httpx.Request], httpx.Response]:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/mood_entries":
            return mood_response(req)
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    return _handler


def _mood_requests(captured: List[httpx.Request]) -> List[httpx.Request]:
    return [r for r in captured if r.url.path == "/rest/v1/mood_entries"]


def _assert_user_credentials(req: httpx.Request) -> None:
    assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert req.headers["apikey"] == TEST_PUBLISHABLE_KEY


# --------------------------------------------------------------------------- #
# Create
# --------------------------------------------------------------------------- #
def test_create_mood_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[_row()])),
    )

    res = client.post(
        "/v1/moods",
        headers=AUTH,
        json={"mood": "calm", "intensity": 5, "notes": "  test note  "},
    )

    assert res.status_code == 201
    assert res.json() == _row()
    assert TEST_PUBLISHABLE_KEY not in res.text
    assert TEST_TOKEN not in res.text

    (req,) = _mood_requests(captured)
    assert req.method == "POST"
    _assert_user_credentials(req)
    assert req.headers["prefer"] == "return=representation"
    assert json.loads(req.content) == {
        "mood": "calm",
        "intensity": 5,
        "notes": "test note",
        "user_id": VERIFIED_USER_ID,
    }


def test_create_mood_minimal_body_and_recorded_at(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(
                201, json=[_row(intensity=None, notes=None)]
            )
        ),
    )

    res = client.post(
        "/v1/moods",
        headers=AUTH,
        json={"mood": "happy", "recorded_at": "2026-12-27T08:30:00Z"},
    )

    assert res.status_code == 201
    sent = json.loads(_mood_requests(captured)[0].content)
    assert sent["mood"] == "happy"
    assert sent["user_id"] == VERIFIED_USER_ID
    assert "intensity" not in sent and "notes" not in sent
    assert sent["recorded_at"].startswith("2026-12-27T08:30:00")


@pytest.mark.parametrize("mood", ALL_MOODS)
def test_create_mood_accepts_all_canonical_moods(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, mood: str
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[_row(mood=mood)])),
    )
    res = client.post("/v1/moods", headers=AUTH, json={"mood": mood})
    assert res.status_code == 201
    assert res.json()["mood"] == mood


def test_create_mood_ignores_client_supplied_user_id(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[_row()])),
    )

    res = client.post(
        "/v1/moods?user_id=" + OTHER_USER_ID,
        headers=AUTH,
        json={"mood": "calm", "user_id": OTHER_USER_ID, "id": OTHER_MOOD_ID},
    )

    assert res.status_code == 201
    sent = json.loads(_mood_requests(captured)[0].content)
    assert sent["user_id"] == VERIFIED_USER_ID
    assert "id" not in sent


@pytest.mark.parametrize("bad_mood", ["ecstatic", "", "HAPPY", "😊", None, 5])
def test_create_mood_invalid_mood_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, bad_mood
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post("/v1/moods", headers=AUTH, json={"mood": bad_mood})
    assert res.status_code == 422
    assert _mood_requests(captured) == []


def test_create_mood_missing_mood_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post("/v1/moods", headers=AUTH, json={"intensity": 3})
    assert res.status_code == 422


@pytest.mark.parametrize("bad_intensity", [0, -1, 11, 100, 5.5, "5", True])
def test_create_mood_invalid_intensity_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, bad_intensity
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post(
        "/v1/moods", headers=AUTH, json={"mood": "calm", "intensity": bad_intensity}
    )
    assert res.status_code == 422
    assert _mood_requests(captured) == []


@pytest.mark.parametrize("good_intensity", [1, 10])
def test_create_mood_intensity_boundaries_accepted(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, good_intensity: int
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(201, json=[_row(intensity=good_intensity)])
        ),
    )
    res = client.post(
        "/v1/moods", headers=AUTH, json={"mood": "calm", "intensity": good_intensity}
    )
    assert res.status_code == 201


def test_create_mood_notes_too_long_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post(
        "/v1/moods", headers=AUTH, json={"mood": "calm", "notes": "x" * 2001}
    )
    assert res.status_code == 422


def test_create_mood_naive_recorded_at_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post(
        "/v1/moods",
        headers=AUTH,
        json={"mood": "calm", "recorded_at": "2026-12-27T08:30:00"},
    )
    assert res.status_code == 422


def test_create_mood_database_check_violation_returns_400(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(
                400,
                json={
                    "code": "23514",
                    "message": 'new row violates check constraint "mood_entries_mood_valid"',
                },
            )
        ),
    )
    res = client.post("/v1/moods", headers=AUTH, json={"mood": "calm"})
    assert res.status_code == 400
    assert res.json() == {"detail": "Invalid mood entry data."}
    assert "23514" not in res.text and "mood_entries_mood_valid" not in res.text


def test_create_mood_rls_rejection_returns_403(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(
                403,
                json={
                    "code": "42501",
                    "message": 'new row violates row-level security policy for table "mood_entries"',
                },
            )
        ),
    )
    res = client.post("/v1/moods", headers=AUTH, json={"mood": "calm"})
    assert res.status_code == 403
    assert "row-level" not in res.text and "42501" not in res.text


def test_create_mood_empty_representation_is_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[])),
    )
    res = client.post("/v1/moods", headers=AUTH, json={"mood": "calm"})
    assert res.status_code == 502


# --------------------------------------------------------------------------- #
# List
# --------------------------------------------------------------------------- #
def test_list_moods_success_newest_first(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = [
        _row(mood_id=MOOD_ID, recorded_at="2026-12-28T10:00:00+00:00"),
        _row(mood_id=OTHER_MOOD_ID, mood="sad", recorded_at="2026-12-27T10:00:00+00:00"),
    ]
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=rows)),
    )

    res = client.get("/v1/moods", headers=AUTH)

    assert res.status_code == 200
    assert res.json() == rows

    (req,) = _mood_requests(captured)
    assert req.method == "GET"
    _assert_user_credentials(req)
    params = req.url.params
    assert params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert params["order"] == "recorded_at.desc,id.desc"
    assert params["limit"] == "50"
    assert params["offset"] == "0"


def test_list_moods_pagination_and_client_user_id_ignored(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )

    res = client.get(
        f"/v1/moods?limit=10&offset=20&user_id={OTHER_USER_ID}", headers=AUTH
    )

    assert res.status_code == 200
    assert res.json() == []
    params = _mood_requests(captured)[0].url.params
    assert params["limit"] == "10"
    assert params["offset"] == "20"
    assert params["user_id"] == f"eq.{VERIFIED_USER_ID}"


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "offset=-1", "limit=abc"])
def test_list_moods_invalid_pagination_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, query: str
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.get(f"/v1/moods?{query}", headers=AUTH)
    assert res.status_code == 422


def test_list_moods_malformed_payload_is_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json={"oops": True})),
    )
    res = client.get("/v1/moods", headers=AUTH)
    assert res.status_code == 502
    assert res.json() == {"detail": "Unexpected response from mood service."}


def test_list_moods_row_with_unknown_mood_is_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(200, json=[_row(mood="not-a-mood")])
        ),
    )
    res = client.get("/v1/moods", headers=AUTH)
    assert res.status_code == 502


def test_list_moods_row_missing_fields_is_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[{"id": MOOD_ID}])),
    )
    res = client.get("/v1/moods", headers=AUTH)
    assert res.status_code == 502


# --------------------------------------------------------------------------- #
# Retrieve
# --------------------------------------------------------------------------- #
def test_get_mood_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[_row()])),
    )

    res = client.get(f"/v1/moods/{MOOD_ID}", headers=AUTH)

    assert res.status_code == 200
    assert res.json() == _row()
    (req,) = _mood_requests(captured)
    assert req.method == "GET"
    _assert_user_credentials(req)
    assert req.url.params["id"] == f"eq.{MOOD_ID}"
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


def test_get_mood_not_found(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.get(f"/v1/moods/{MOOD_ID}", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Mood entry not found."}


def test_get_other_users_entry_is_404_and_scoped_to_verified_user(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # RLS + the user_id filter mean another user's row is simply invisible.
    def _mood_response(req: httpx.Request) -> httpx.Response:
        if req.url.params["user_id"] == f"eq.{OTHER_USER_ID}":
            return httpx.Response(200, json=[_row(mood_id=OTHER_MOOD_ID)])
        return httpx.Response(200, json=[])

    captured = _mock_supabase(monkeypatch, _routing_handler(_mood_response))

    res = client.get(
        f"/v1/moods/{OTHER_MOOD_ID}?user_id={OTHER_USER_ID}", headers=AUTH
    )

    assert res.status_code == 404
    assert (
        _mood_requests(captured)[0].url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    )


@pytest.mark.parametrize("method", ["get", "patch", "delete"])
def test_invalid_uuid_path_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, method: str
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    kwargs = {"json": {"mood": "calm"}} if method == "patch" else {}
    res = getattr(client, method)("/v1/moods/not-a-uuid", headers=AUTH, **kwargs)
    assert res.status_code == 422
    assert _mood_requests(captured) == []


# --------------------------------------------------------------------------- #
# Update
# --------------------------------------------------------------------------- #
def test_update_mood_success_sends_only_provided_fields(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(200, json=[_row(mood="happy", intensity=8)])
        ),
    )

    res = client.patch(
        f"/v1/moods/{MOOD_ID}",
        headers=AUTH,
        json={
            "mood": "happy",
            "intensity": 8,
            "user_id": OTHER_USER_ID,
            "id": OTHER_MOOD_ID,
            "recorded_at": "2020-01-01T00:00:00Z",
        },
    )

    assert res.status_code == 200
    assert res.json()["mood"] == "happy"
    assert res.json()["intensity"] == 8

    (req,) = _mood_requests(captured)
    assert req.method == "PATCH"
    _assert_user_credentials(req)
    assert req.headers["prefer"] == "return=representation"
    assert req.url.params["id"] == f"eq.{MOOD_ID}"
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    # Ownership/identity fields and recorded_at can never be changed via PATCH.
    assert json.loads(req.content) == {"mood": "happy", "intensity": 8}


def test_update_mood_can_clear_intensity_and_notes(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(200, json=[_row(intensity=None, notes=None)])
        ),
    )

    res = client.patch(
        f"/v1/moods/{MOOD_ID}",
        headers=AUTH,
        json={"intensity": None, "notes": "   "},
    )

    assert res.status_code == 200
    assert json.loads(_mood_requests(captured)[0].content) == {
        "intensity": None,
        "notes": None,
    }


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"user_id": OTHER_USER_ID},
        {"mood": None},
        {"mood": "ecstatic"},
        {"intensity": 0},
        {"intensity": 11},
        {"notes": "x" * 2001},
    ],
)
def test_update_mood_invalid_body_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, body: dict
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.patch(f"/v1/moods/{MOOD_ID}", headers=AUTH, json=body)
    assert res.status_code == 422
    assert _mood_requests(captured) == []


def test_update_mood_not_found(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.patch(f"/v1/moods/{MOOD_ID}", headers=AUTH, json={"mood": "sad"})
    assert res.status_code == 404
    assert res.json() == {"detail": "Mood entry not found."}


def test_update_other_users_entry_is_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # PostgREST + RLS update zero rows for a row the caller does not own.
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.patch(
        f"/v1/moods/{OTHER_MOOD_ID}?user_id={OTHER_USER_ID}",
        headers=AUTH,
        json={"mood": "sad", "user_id": OTHER_USER_ID},
    )
    assert res.status_code == 404
    req = _mood_requests(captured)[0]
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert "user_id" not in json.loads(req.content)


# --------------------------------------------------------------------------- #
# Delete
# --------------------------------------------------------------------------- #
def test_delete_mood_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[{"id": MOOD_ID}])),
    )

    res = client.delete(f"/v1/moods/{MOOD_ID}", headers=AUTH)

    assert res.status_code == 204
    assert res.content == b""
    (req,) = _mood_requests(captured)
    assert req.method == "DELETE"
    _assert_user_credentials(req)
    assert req.url.params["id"] == f"eq.{MOOD_ID}"
    assert req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


def test_delete_mood_not_found(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.delete(f"/v1/moods/{MOOD_ID}", headers=AUTH)
    assert res.status_code == 404


def test_delete_other_users_entry_is_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[])),
    )
    res = client.delete(
        f"/v1/moods/{OTHER_MOOD_ID}?user_id={OTHER_USER_ID}", headers=AUTH
    )
    assert res.status_code == 404
    assert (
        _mood_requests(captured)[0].url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    )


# --------------------------------------------------------------------------- #
# Authentication
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("post", "/v1/moods", {"json": {"mood": "calm"}}),
        ("get", "/v1/moods", {}),
        ("get", f"/v1/moods/{MOOD_ID}", {}),
        ("patch", f"/v1/moods/{MOOD_ID}", {"json": {"mood": "calm"}}),
        ("delete", f"/v1/moods/{MOOD_ID}", {}),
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
        ("post", "/v1/moods", {"json": {"mood": "calm"}}),
        ("get", "/v1/moods", {}),
        ("get", f"/v1/moods/{MOOD_ID}", {}),
        ("patch", f"/v1/moods/{MOOD_ID}", {"json": {"mood": "calm"}}),
        ("delete", f"/v1/moods/{MOOD_ID}", {}),
    ],
)
def test_invalid_authentication_returns_401_and_never_touches_table(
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
    assert _mood_requests(captured) == []


def test_postgrest_401_is_mapped_to_safe_401(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            lambda req: httpx.Response(401, json={"message": "JWT expired"})
        ),
    )
    res = client.get("/v1/moods", headers=AUTH)
    assert res.status_code == 401
    assert res.json() == {"detail": "Invalid or expired access token."}


# --------------------------------------------------------------------------- #
# Supabase failures
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("post", "/v1/moods", {"json": {"mood": "calm"}}),
        ("get", "/v1/moods", {}),
        ("get", f"/v1/moods/{MOOD_ID}", {}),
        ("patch", f"/v1/moods/{MOOD_ID}", {"json": {"mood": "calm"}}),
        ("delete", f"/v1/moods/{MOOD_ID}", {}),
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
    assert res.json() == {"detail": "Mood service is currently unavailable."}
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
    def _mood_response(req: httpx.Request) -> httpx.Response:
        raise exc

    _mock_supabase(monkeypatch, _routing_handler(_mood_response))
    res = client.get("/v1/moods", headers=AUTH)
    assert res.status_code == 503
    assert res.json() == {"detail": "Mood service is currently unavailable."}
    assert TEST_TOKEN not in res.text and TEST_PUBLISHABLE_KEY not in res.text


def test_supabase_non_json_success_body_is_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, text="<html>nope</html>")),
    )
    res = client.get(f"/v1/moods/{MOOD_ID}", headers=AUTH)
    assert res.status_code == 502


def test_unexpected_4xx_is_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(418, json={"message": "teapot"})),
    )
    res = client.get("/v1/moods", headers=AUTH)
    assert res.status_code == 502
    assert "teapot" not in res.text


def test_mood_service_missing_env_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    res = client.get("/v1/moods", headers=AUTH)
    assert res.status_code == 503
