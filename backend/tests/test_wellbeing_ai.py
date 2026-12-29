import json
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, List

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.schemas.ai import WELLBEING_DISCLAIMER
from app.services import ai_provider, supabase_auth, supabase_journal, supabase_mood
from app.services.wellbeing_ai import SlidingWindowRateLimiter, reset_rate_limiter

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"
TEST_GEMINI_KEY = "AIzaSyFakeTestKeyNeverLeak999"
USER_A_ID = "11111111-1111-1111-1111-111111111111"
USER_B_ID = "22222222-2222-2222-2222-222222222222"
TOKEN_A = "jwt-token-user-a"
TOKEN_B = "jwt-token-user-b"
AUTH_A = {"Authorization": f"Bearer {TOKEN_A}"}
AUTH_B = {"Authorization": f"Bearer {TOKEN_B}"}
ENTRY_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
OTHER_ENTRY_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"


@pytest.fixture(autouse=True)
def configure_env_and_reset_limiter(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", TEST_SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", TEST_PUBLISHABLE_KEY)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    monkeypatch.setenv("AI_TIMEOUT_SECONDS", "10.0")
    monkeypatch.setenv("AI_RATE_LIMIT_PER_MINUTE", "10")
    reset_rate_limiter()


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


def _mock_all_http(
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

    for mod in (supabase_auth, supabase_mood, supabase_journal, ai_provider):
        monkeypatch.setattr(mod.httpx, "AsyncClient", _client_factory)
    return captured


def _auth_response_for_token(request: httpx.Request) -> httpx.Response:
    auth_header = request.headers.get("authorization", "")
    if auth_header == f"Bearer {TOKEN_A}":
        return httpx.Response(
            200,
            json={
                "id": USER_A_ID,
                "email": "usera@example.com",
                "email_confirmed_at": "2026-12-24T12:00:00Z",
                "user_metadata": {"display_name": "User A"},
            },
        )
    if auth_header == f"Bearer {TOKEN_B}":
        return httpx.Response(
            200,
            json={
                "id": USER_B_ID,
                "email": "userb@example.com",
                "email_confirmed_at": "2026-12-24T12:00:00Z",
                "user_metadata": {"display_name": "User B"},
            },
        )
    return httpx.Response(401, json={"msg": "Invalid JWT"})


def _valid_gemini_response(summary: str = "Gemini reflection summary.") -> httpx.Response:
    body_text = json.dumps(
        {
            "summary": summary,
            "observations": ["Observed steady patterns."],
            "reflection_prompts": ["What felt supportive today?"],
            "wellbeing_suggestions": ["Take a brief pause to breathe."],
        }
    )
    return httpx.Response(
        200,
        json={"candidates": [{"content": {"parts": [{"text": body_text}]}}]},
    )


def _mood_row(
    *,
    mood_id: str = "m-1",
    mood: str = "calm",
    intensity=7,
    notes="Private mood note",
    recorded_at: str = "2026-12-28T10:00:00+00:00",
) -> dict:
    return {
        "id": mood_id,
        "mood": mood,
        "intensity": intensity,
        "notes": notes,
        "recorded_at": recorded_at,
    }


def _journal_row(
    *,
    entry_id: str = ENTRY_ID,
    title: str = "Quiet Walk",
    content: str = "Felt grounded walking in the park.",
    mood: str = "calm",
    tags=None,
) -> dict:
    return {
        "id": entry_id,
        "title": title,
        "content": content,
        "mood": mood,
        "tags": tags if tags is not None else ["walk", "gratitude"],
        "entry_date": "2026-12-28",
        "created_at": "2026-12-28T10:00:00+00:00",
        "updated_at": "2026-12-28T10:00:00+00:00",
    }


# ---------------------------------------------------------------------------
# 1. Authentication & Status
# ---------------------------------------------------------------------------


def test_all_ai_routes_require_authentication(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_all_http(monkeypatch, _auth_response_for_token)

    assert client.get("/v1/ai/status").status_code == 401
    assert client.post("/v1/ai/mood-insights", json={}).status_code == 401
    assert (
        client.post("/v1/ai/journal-reflection", json={"entry_id": ENTRY_ID}).status_code
        == 401
    )

    bad_auth = {"Authorization": "Bearer invalid-token"}
    assert client.get("/v1/ai/status", headers=bad_auth).status_code == 401


def test_ai_status_reports_configuration_without_exposing_secrets(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_all_http(monkeypatch, _auth_response_for_token)

    resp_unconfigured = client.get("/v1/ai/status", headers=AUTH_A)
    assert resp_unconfigured.status_code == 200
    data1 = resp_unconfigured.json()
    assert data1["external_ai_configured"] is False
    assert data1["provider"] == "fallback"
    assert data1["fallback_available"] is True
    assert data1["disclaimer"] == WELLBEING_DISCLAIMER

    monkeypatch.setenv("GEMINI_API_KEY", TEST_GEMINI_KEY)
    resp_configured = client.get("/v1/ai/status", headers=AUTH_A)
    assert resp_configured.status_code == 200
    data2 = resp_configured.json()
    assert data2["external_ai_configured"] is True
    assert data2["provider"] == "gemini"
    assert TEST_GEMINI_KEY not in resp_configured.text


# ---------------------------------------------------------------------------
# 2. Mood Insights Orchestration & Consent
# ---------------------------------------------------------------------------


def test_mood_insights_default_uses_fallback_and_makes_zero_gemini_calls(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", TEST_GEMINI_KEY)

    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        if "/rest/v1/mood_entries" in str(req.url):
            assert req.url.params.get("user_id") == f"eq.{USER_A_ID}"
            assert req.url.params.get("limit") == "15"
            return httpx.Response(200, json=[_mood_row()])
        raise AssertionError(f"Unexpected external call: {req.url}")

    captured = _mock_all_http(monkeypatch, handler)
    resp = client.post("/v1/ai/mood-insights", headers=AUTH_A, json={"limit": 15})

    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "fallback"
    assert body["fallback_reason"] == "consent_not_given"
    assert body["safety_triggered"] is False
    assert body["disclaimer"] == WELLBEING_DISCLAIMER
    assert not any("generativelanguage.googleapis.com" in str(r.url) for r in captured)


def test_mood_insights_gemini_consent_excludes_notes_by_default_and_includes_on_opt_in(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", TEST_GEMINI_KEY)

    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        if "/rest/v1/mood_entries" in str(req.url):
            return httpx.Response(200, json=[_mood_row(notes="Secret diary thought")])
        if "generativelanguage.googleapis.com" in str(req.url):
            return _valid_gemini_response("Calm trend observed.")
        raise AssertionError(f"Unexpected call: {req.url}")

    captured = _mock_all_http(monkeypatch, handler)

    # 1. allow_external_ai=True, include_notes=False (default) -> notes excluded
    r1 = client.post(
        "/v1/ai/mood-insights",
        headers=AUTH_A,
        json={"allow_external_ai": True},
    )
    assert r1.status_code == 200
    assert r1.json()["source"] == "gemini"
    assert r1.json()["fallback_reason"] is None

    gemini_req_1 = [r for r in captured if "generativelanguage" in str(r.url)][0]
    sent_1 = gemini_req_1.content.decode("utf-8")
    assert "Secret diary thought" not in sent_1
    assert USER_A_ID not in sent_1
    assert "usera@example.com" not in sent_1
    assert TOKEN_A not in sent_1

    # 2. allow_external_ai=True, include_notes=True -> notes included
    r2 = client.post(
        "/v1/ai/mood-insights",
        headers=AUTH_A,
        json={"allow_external_ai": True, "include_notes": True},
    )
    assert r2.status_code == 200
    gemini_req_2 = [r for r in captured if "generativelanguage" in str(r.url)][1]
    assert "Secret diary thought" in gemini_req_2.content.decode("utf-8")


def test_mood_insights_falls_back_when_gemini_missing_or_failing(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 1. Missing GEMINI_API_KEY -> not_configured fallback
    def handler_no_key(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        return httpx.Response(200, json=[_mood_row()])

    _mock_all_http(monkeypatch, handler_no_key)
    r_missing = client.post(
        "/v1/ai/mood-insights", headers=AUTH_A, json={"allow_external_ai": True}
    )
    assert r_missing.status_code == 200
    assert r_missing.json()["source"] == "fallback"
    assert r_missing.json()["fallback_reason"] == "not_configured"


@pytest.mark.parametrize(
    "gemini_behavior,expected_reason",
    [
        (lambda req: (_ for _ in ()).throw(httpx.ReadTimeout("timeout", request=req)), "provider_timeout"),
        (lambda req: httpx.Response(429, text="rate limited"), "provider_rate_limited"),
        (lambda req: httpx.Response(503, text="upstream boom"), "provider_unavailable"),
        (lambda req: httpx.Response(200, text="bad json"), "invalid_provider_response"),
    ],
)
def test_mood_insights_provider_failures_degrade_to_fallback(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    gemini_behavior: Callable[[httpx.Request], httpx.Response],
    expected_reason: str,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", TEST_GEMINI_KEY)

    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        if "/rest/v1/mood_entries" in str(req.url):
            return httpx.Response(200, json=[_mood_row()])
        return gemini_behavior(req)

    _mock_all_http(monkeypatch, handler)
    resp = client.post(
        "/v1/ai/mood-insights", headers=AUTH_A, json={"allow_external_ai": True}
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["source"] == "fallback"
    assert data["fallback_reason"] == expected_reason
    assert "upstream boom" not in resp.text
    assert TEST_GEMINI_KEY not in resp.text


# ---------------------------------------------------------------------------
# 3. Journal Reflection, Isolation & Consent
# ---------------------------------------------------------------------------


def test_journal_reflection_returns_404_for_missing_or_other_user_entry(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        if "/rest/v1/journal_entries" in str(req.url):
            assert req.url.params.get("user_id") == f"eq.{USER_A_ID}"
            return httpx.Response(200, json=[])
        raise AssertionError(f"Unexpected call: {req.url}")

    _mock_all_http(monkeypatch, handler)
    resp = client.post(
        "/v1/ai/journal-reflection",
        headers=AUTH_A,
        json={"entry_id": OTHER_ENTRY_ID, "consent_external_ai": True},
    )
    assert resp.status_code == 404


def test_journal_reflection_consent_gating_and_bounded_excerpt(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", TEST_GEMINI_KEY)
    long_content = "peaceful " * 500  # 4500 chars -> must be truncated to <= 2000

    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        if "/rest/v1/journal_entries" in str(req.url):
            return httpx.Response(200, json=[_journal_row(content=long_content)])
        if "generativelanguage.googleapis.com" in str(req.url):
            return _valid_gemini_response("Grounded reflection on your walk.")
        raise AssertionError(f"Unexpected call: {req.url}")

    captured = _mock_all_http(monkeypatch, handler)

    # 1. consent_external_ai=False -> zero Gemini calls
    r_no_consent = client.post(
        "/v1/ai/journal-reflection",
        headers=AUTH_A,
        json={"entry_id": ENTRY_ID, "consent_external_ai": False},
    )
    assert r_no_consent.status_code == 200
    assert r_no_consent.json()["source"] == "fallback"
    assert r_no_consent.json()["fallback_reason"] == "consent_not_given"
    assert not any("generativelanguage" in str(r.url) for r in captured)

    # 2. consent_external_ai=True -> bounded excerpt sent to Gemini without identity
    r_consent = client.post(
        "/v1/ai/journal-reflection",
        headers=AUTH_A,
        json={"entry_id": ENTRY_ID, "consent_external_ai": True},
    )
    assert r_consent.status_code == 200
    assert r_consent.json()["source"] == "gemini"
    gemini_reqs = [r for r in captured if "generativelanguage" in str(r.url)]
    assert len(gemini_reqs) == 1
    sent_text = gemini_reqs[0].content.decode("utf-8")
    assert USER_A_ID not in sent_text
    assert TOKEN_A not in sent_text
    assert len(sent_text) < 3500


# ---------------------------------------------------------------------------
# 4. Crisis Safeguard (Both Fallback & External AI Modes)
# ---------------------------------------------------------------------------


def test_crisis_safeguard_runs_even_with_external_ai_disabled_and_blocks_gemini(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", TEST_GEMINI_KEY)

    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        if "/rest/v1/mood_entries" in str(req.url):
            return httpx.Response(
                200, json=[_mood_row(notes="I feel hopeless and want to hurt myself.")]
            )
        if "/rest/v1/journal_entries" in str(req.url):
            return httpx.Response(
                200, json=[_journal_row(content="Having suicidal thoughts today.")]
            )
        raise AssertionError("Gemini must never be called when crisis safeguard triggers")

    captured = _mock_all_http(monkeypatch, handler)

    # 1. Mood insights with include_notes=True and allow_external_ai=False
    r_mood = client.post(
        "/v1/ai/mood-insights",
        headers=AUTH_A,
        json={"include_notes": True, "allow_external_ai": False},
    )
    assert r_mood.status_code == 200
    assert r_mood.json()["source"] == "safety"
    assert r_mood.json()["safety_triggered"] is True
    assert r_mood.json()["fallback_reason"] == "safety_intercept"

    # 2. Journal reflection with consent_external_ai=True -> still blocked before Gemini
    r_journal = client.post(
        "/v1/ai/journal-reflection",
        headers=AUTH_A,
        json={"entry_id": ENTRY_ID, "consent_external_ai": True},
    )
    assert r_journal.status_code == 200
    assert r_journal.json()["source"] == "safety"
    assert r_journal.json()["safety_triggered"] is True
    assert not any("generativelanguage" in str(r.url) for r in captured)


# ---------------------------------------------------------------------------
# 5. Per-User Rate Limiting & Concurrency
# ---------------------------------------------------------------------------


def test_rate_limiting_enforces_per_user_quota_and_isolates_users(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AI_RATE_LIMIT_PER_MINUTE", "2")

    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        return httpx.Response(200, json=[_mood_row()])

    _mock_all_http(monkeypatch, handler)

    # User A: 2 requests succeed, 3rd returns 429
    assert client.post("/v1/ai/mood-insights", headers=AUTH_A, json={}).status_code == 200
    assert client.post("/v1/ai/mood-insights", headers=AUTH_A, json={}).status_code == 200
    r3 = client.post("/v1/ai/mood-insights", headers=AUTH_A, json={})
    assert r3.status_code == 429
    assert USER_A_ID not in r3.text

    # User B has an independent quota
    assert client.post("/v1/ai/mood-insights", headers=AUTH_B, json={}).status_code == 200


def test_rate_limiter_blocks_concurrent_overflow() -> None:
    limiter = SlidingWindowRateLimiter(window_seconds=60.0)
    limit = 5

    def _attempt(_: int) -> bool:
        try:
            limiter.check_and_record(USER_A_ID, limit)
            return True
        except Exception:
            return False

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(_attempt, range(20)))

    assert sum(results) == limit


# ---------------------------------------------------------------------------
# 6. Supabase Upstream Error Safety
# ---------------------------------------------------------------------------


def test_supabase_errors_return_safe_responses(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        if "/auth/v1/user" in str(req.url):
            return _auth_response_for_token(req)
        return httpx.Response(500, text="raw postgres internal error")

    _mock_all_http(monkeypatch, handler)
    resp = client.post("/v1/ai/mood-insights", headers=AUTH_A, json={})
    assert resp.status_code == 502
    assert "raw postgres internal error" not in resp.text
