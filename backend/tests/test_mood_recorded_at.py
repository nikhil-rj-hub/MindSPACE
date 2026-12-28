import json
from datetime import datetime, timedelta, timezone
from typing import Callable, List

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.main import app
from app.schemas import mood as mood_schema
from app.schemas.mood import MoodCreateRequest
from app.services import supabase_mood

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"
VERIFIED_USER_ID = "11111111-1111-1111-1111-111111111111"
TEST_TOKEN = "valid-user-jwt-token"
AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}
MOOD_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"

# Frozen "now" used for all recorded_at boundary tests (no real clock involved).
FROZEN_NOW = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def configure_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", TEST_SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", TEST_PUBLISHABLE_KEY)


@pytest.fixture
def frozen_now(monkeypatch: pytest.MonkeyPatch) -> datetime:
    monkeypatch.setattr(mood_schema, "_utc_now", lambda: FROZEN_NOW)
    return FROZEN_NOW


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

    monkeypatch.setattr(supabase_mood.httpx, "AsyncClient", _client_factory)
    return captured


def _routing_handler(mood_response) -> Callable[[httpx.Request], httpx.Response]:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return httpx.Response(
                200,
                json={
                    "id": VERIFIED_USER_ID,
                    "email": "tester@example.com",
                    "email_confirmed_at": "2026-12-24T12:00:00Z",
                },
            )
        return mood_response(req)

    return _handler


def _row(recorded_at: str = "2026-12-28T10:00:00+00:00") -> dict:
    return {
        "id": MOOD_ID,
        "mood": "calm",
        "intensity": 5,
        "notes": None,
        "recorded_at": recorded_at,
    }


# --------------------------------------------------------------------------- #
# Schema-level boundary tests (frozen clock)
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "offset",
    [
        timedelta(days=-30),
        timedelta(seconds=-1),
        timedelta(0),
        timedelta(minutes=4),
        timedelta(minutes=4, seconds=59),
        timedelta(minutes=5),  # exactly the limit is accepted
    ],
    ids=["30d-past", "1s-past", "now", "4min", "4m59s", "exactly-5min"],
)
def test_recorded_at_within_allowed_window_is_accepted(
    frozen_now: datetime, offset: timedelta
) -> None:
    ts = frozen_now + offset
    req = MoodCreateRequest(mood="calm", recorded_at=ts)
    assert req.recorded_at == ts


@pytest.mark.parametrize(
    "offset",
    [
        timedelta(minutes=5, microseconds=1),
        timedelta(minutes=5, seconds=1),
        timedelta(minutes=6),
        timedelta(hours=1),
        timedelta(days=365),
    ],
    ids=["5min+1us", "5min+1s", "6min", "1h", "1y"],
)
def test_recorded_at_beyond_five_minutes_is_rejected(
    frozen_now: datetime, offset: timedelta
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        MoodCreateRequest(mood="calm", recorded_at=frozen_now + offset)
    assert "recorded_at" in str(exc_info.value)


def test_recorded_at_missing_or_null_is_accepted(frozen_now: datetime) -> None:
    assert MoodCreateRequest(mood="calm").recorded_at is None
    assert MoodCreateRequest(mood="calm", recorded_at=None).recorded_at is None


def test_recorded_at_comparison_respects_timezone_offsets(
    frozen_now: datetime,
) -> None:
    # 17:30 at +05:30 == 12:00 UTC == "now" -> accepted.
    accepted = MoodCreateRequest.model_validate(
        {"mood": "calm", "recorded_at": "2026-12-28T17:30:00+05:30"}
    )
    assert accepted.recorded_at == frozen_now

    # Same wall-clock digits in UTC would be 5.5h in the future -> rejected.
    with pytest.raises(ValidationError):
        MoodCreateRequest.model_validate(
            {"mood": "calm", "recorded_at": "2026-12-28T17:30:00Z"}
        )


def test_recorded_at_still_requires_timezone(frozen_now: datetime) -> None:
    with pytest.raises(ValidationError):
        MoodCreateRequest.model_validate(
            {"mood": "calm", "recorded_at": "2026-12-28T11:00:00"}
        )


def test_other_create_validation_unchanged(frozen_now: datetime) -> None:
    with pytest.raises(ValidationError):
        MoodCreateRequest(mood="ecstatic")
    with pytest.raises(ValidationError):
        MoodCreateRequest(mood="calm", intensity=11)
    with pytest.raises(ValidationError):
        MoodCreateRequest(mood="calm", notes="x" * 2001)


# --------------------------------------------------------------------------- #
# API-level tests
# --------------------------------------------------------------------------- #
def test_api_create_accepts_timestamp_at_boundary(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, frozen_now: datetime
) -> None:
    boundary = frozen_now + timedelta(minutes=5)
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[_row()])),
    )

    res = client.post(
        "/v1/moods",
        headers=AUTH,
        json={"mood": "calm", "recorded_at": boundary.isoformat()},
    )

    assert res.status_code == 201
    mood_reqs = [r for r in captured if r.url.path == "/rest/v1/mood_entries"]
    sent = json.loads(mood_reqs[0].content)
    assert datetime.fromisoformat(sent["recorded_at"]) == boundary


def test_api_create_rejects_future_timestamp_before_any_database_call(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, frozen_now: datetime
) -> None:
    too_far = frozen_now + timedelta(minutes=5, seconds=1)
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[_row()])),
    )

    res = client.post(
        "/v1/moods",
        headers=AUTH,
        json={"mood": "calm", "recorded_at": too_far.isoformat()},
    )

    assert res.status_code == 422
    assert [r for r in captured if r.url.path == "/rest/v1/mood_entries"] == []


def test_api_create_without_recorded_at_still_works(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, frozen_now: datetime
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(201, json=[_row()])),
    )

    res = client.post("/v1/moods", headers=AUTH, json={"mood": "calm"})

    assert res.status_code == 201
    mood_reqs = [r for r in captured if r.url.path == "/rest/v1/mood_entries"]
    assert "recorded_at" not in json.loads(mood_reqs[0].content)


def test_patch_behaviour_unchanged_recorded_at_still_ignored(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, frozen_now: datetime
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[_row()])),
    )

    # A far-future recorded_at on PATCH is neither validated nor forwarded.
    res = client.patch(
        f"/v1/moods/{MOOD_ID}",
        headers=AUTH,
        json={"mood": "happy", "recorded_at": "2099-01-01T00:00:00Z"},
    )

    assert res.status_code == 200
    mood_reqs = [r for r in captured if r.url.path == "/rest/v1/mood_entries"]
    assert json.loads(mood_reqs[0].content) == {"mood": "happy"}


def test_patch_with_only_recorded_at_is_still_rejected_as_empty(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, frozen_now: datetime
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(lambda req: httpx.Response(200, json=[_row()])),
    )
    res = client.patch(
        f"/v1/moods/{MOOD_ID}",
        headers=AUTH,
        json={"recorded_at": "2026-12-28T11:00:00Z"},
    )
    assert res.status_code == 422
