"""Automated live Supabase + Gemini integration test suite for MindSpace AI API.

Usage (from `backend/`):
    .\\.venv\\Scripts\\python.exe scripts/test_ai_live.py

Required environment variables (loaded from `backend/.env` or process env):
    SUPABASE_URL                 Supabase project URL
    SUPABASE_PUBLISHABLE_KEY     Supabase publishable (anon) key
    TEST_USER_EMAIL              Synthetic test account 1 email
    TEST_USER_PASSWORD           Synthetic test account 1 password

Optional environment variables:
    GEMINI_API_KEY               If set, live Gemini consent tests also execute
    TEST_USER2_EMAIL             Synthetic test account 2 email (cross-user isolation test)
    TEST_USER2_PASSWORD          Synthetic test account 2 password (cross-user isolation test)

Security guarantees:
    - Uses synthetic, clearly labelled test data only.
    - Never prints or logs passwords, access tokens, emails, API keys, or journal text.
    - Never uses a service-role key or bypasses RLS.
    - Always deletes every mood/journal record it creates via try/finally.
    - Never deletes records it did not create.
"""

import asyncio
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from dotenv import load_dotenv
from pydantic import ValidationError

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

load_dotenv(dotenv_path=BACKEND_DIR / ".env", override=False)

from app.core.config import ConfigurationError, get_settings  # noqa: E402
from app.main import app  # noqa: E402
from app.schemas.ai import (  # noqa: E402
    WELLBEING_DISCLAIMER,
    AIStatusResponse,
    WellbeingInsightResponse,
)

REQUEST_TIMEOUT_SECONDS = 25.0


class TestRecorder:
    def __init__(self) -> None:
        self.counts: Dict[str, int] = {"PASS": 0, "FAIL": 0, "SKIP": 0, "BLOCKED": 0}
        self.cleanup_failed: bool = False
        self.gemini_reached: List[str] = []

    def record(self, status: str, name: str, detail: str = "") -> None:
        self.counts[status] = self.counts.get(status, 0) + 1
        suffix = f" - {detail}" if detail else ""
        print(f"[{status:7}] {name}{suffix}")

    def has_failures(self) -> bool:
        return self.counts["FAIL"] > 0 or self.cleanup_failed


def _safe_json(res: httpx.Response) -> Any:
    try:
        return res.json()
    except ValueError:
        return None


def _auth_headers(token: str) -> Dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _contains_secret(text: str, secrets: List[Optional[str]]) -> bool:
    for secret in secrets:
        if secret and len(secret) >= 4 and secret in text:
            return True
    return False


async def _login_user(
    client: httpx.AsyncClient, email: str, password: str
) -> Tuple[Optional[str], int, str]:
    res = await client.post(
        "/v1/auth/login",
        json={"email": email, "password": password},
    )
    body = _safe_json(res)
    if res.status_code != 200:
        detail = (
            body.get("detail").strip()
            if isinstance(body, dict) and isinstance(body.get("detail"), str)
            else ""
        )
        return None, res.status_code, detail
    session = body.get("session") if isinstance(body, dict) else None
    token = session.get("access_token") if isinstance(session, dict) else None
    return (token if isinstance(token, str) and token else None), res.status_code, ""


async def _run_suite() -> int:
    recorder = TestRecorder()

    try:
        settings = get_settings()
    except ConfigurationError as exc:
        recorder.record("BLOCKED", "Backend configuration", str(exc))
        return 0

    user1_email = os.getenv("TEST_USER_EMAIL", "").strip()
    user1_password = os.getenv("TEST_USER_PASSWORD", "").strip()
    user2_email = os.getenv("TEST_USER2_EMAIL", "").strip()
    user2_password = os.getenv("TEST_USER2_PASSWORD", "").strip()

    missing_primary = []
    if not user1_email:
        missing_primary.append("TEST_USER_EMAIL")
    if not user1_password:
        missing_primary.append("TEST_USER_PASSWORD")

    secrets_to_guard: List[Optional[str]] = [
        settings.supabase_publishable_key,
        settings.gemini_api_key,
        user1_password,
        user2_password,
    ]

    created_mood_ids: List[str] = []
    created_journal_ids: List[str] = []
    user2_created_journal_ids: List[str] = []
    token1: Optional[str] = None
    token2: Optional[str] = None

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://testserver",
        timeout=REQUEST_TIMEOUT_SECONDS,
    ) as client:
        # ------------------------------------------------------------------
        # 1. Authentication checks (do not require credentials)
        # ------------------------------------------------------------------
        r_no_auth = await client.get("/v1/ai/status")
        r_no_auth_mood = await client.post("/v1/ai/mood-insights", json={})
        r_bad_auth = await client.get(
            "/v1/ai/status", headers=_auth_headers("invalid-token-value")
        )
        if (
            r_no_auth.status_code == 401
            and r_no_auth_mood.status_code == 401
            and r_bad_auth.status_code == 401
        ):
            recorder.record(
                "PASS",
                "Authentication enforcement",
                "missing and invalid bearer tokens rejected with 401",
            )
        else:
            recorder.record(
                "FAIL",
                "Authentication enforcement",
                f"statuses=({r_no_auth.status_code}, {r_no_auth_mood.status_code}, {r_bad_auth.status_code})",
            )

        if missing_primary:
            recorder.record(
                "BLOCKED",
                "Authenticated AI live tests",
                f"missing required env var(s): {', '.join(missing_primary)}",
            )
            _print_summary(recorder)
            return 1 if recorder.has_failures() else 0

        # Authenticate primary synthetic account
        token1, login_status, login_detail = await _login_user(
            client, user1_email, user1_password
        )
        if not token1:
            detail_hint = f" ({login_detail})" if login_detail else ""
            recorder.record(
                "FAIL",
                "Primary test account login",
                f"login returned HTTP {login_status}{detail_hint} — verify TEST_USER_EMAIL "
                "and TEST_USER_PASSWORD in backend/.env belong to an email-confirmed "
                "synthetic Supabase account",
            )
            _print_summary(recorder)
            return 1
        secrets_to_guard.append(token1)
        recorder.record("PASS", "Primary test account login", "authenticated via /v1/auth/login")

        headers1 = _auth_headers(token1)

        try:
            # --------------------------------------------------------------
            # 2. GET /v1/ai/status
            # --------------------------------------------------------------
            external_ai_configured = False
            res_status = await client.get("/v1/ai/status", headers=headers1)
            if res_status.status_code != 200:
                recorder.record(
                    "FAIL", "GET /v1/ai/status", f"expected 200, got {res_status.status_code}"
                )
            else:
                try:
                    parsed_status = AIStatusResponse.model_validate(_safe_json(res_status))
                    external_ai_configured = parsed_status.external_ai_configured
                    leaked = _contains_secret(res_status.text, secrets_to_guard)
                    if (
                        isinstance(parsed_status.external_ai_configured, bool)
                        and parsed_status.fallback_available is True
                        and parsed_status.disclaimer == WELLBEING_DISCLAIMER
                        and not leaked
                    ):
                        recorder.record(
                            "PASS",
                            "GET /v1/ai/status",
                            f"external_ai_configured={external_ai_configured}, provider={parsed_status.provider}",
                        )
                    else:
                        recorder.record("FAIL", "GET /v1/ai/status", "schema or secret check failed")
                except ValidationError:
                    recorder.record("FAIL", "GET /v1/ai/status", "invalid response schema")

            # --------------------------------------------------------------
            # 3. Create synthetic mood entry + Mood insights (no consent)
            # --------------------------------------------------------------
            res_mood_create = await client.post(
                "/v1/moods",
                headers=headers1,
                json={
                    "mood": "calm",
                    "intensity": 7,
                    "notes": "MindSpace automated integration test. Feeling calm after completing a study session.",
                },
            )
            mood_body = _safe_json(res_mood_create)
            if res_mood_create.status_code == 201 and isinstance(mood_body, dict) and mood_body.get("id"):
                created_mood_ids.append(str(mood_body["id"]))
                recorder.record("PASS", "Create synthetic mood entry", f"id={mood_body['id']}")
            else:
                recorder.record(
                    "FAIL",
                    "Create synthetic mood entry",
                    f"expected 201, got {res_mood_create.status_code}",
                )

            res_mood_no_consent = await client.post(
                "/v1/ai/mood-insights",
                headers=headers1,
                json={
                    "limit": 10,
                    "include_notes": False,
                    "allow_external_ai": False,
                },
            )
            if res_mood_no_consent.status_code != 200:
                recorder.record(
                    "FAIL",
                    "POST /v1/ai/mood-insights (no consent)",
                    f"expected 200, got {res_mood_no_consent.status_code}",
                )
            else:
                try:
                    out = WellbeingInsightResponse.model_validate(_safe_json(res_mood_no_consent))
                    if (
                        out.source == "fallback"
                        and out.fallback_reason == "consent_not_given"
                        and out.safety_triggered is False
                        and out.disclaimer == WELLBEING_DISCLAIMER
                    ):
                        recorder.record(
                            "PASS",
                            "POST /v1/ai/mood-insights (no consent)",
                            "source=fallback, reason=consent_not_given",
                        )
                    else:
                        recorder.record(
                            "FAIL",
                            "POST /v1/ai/mood-insights (no consent)",
                            f"unexpected source={out.source}, reason={out.fallback_reason}",
                        )
                except ValidationError:
                    recorder.record(
                        "FAIL", "POST /v1/ai/mood-insights (no consent)", "invalid schema"
                    )

            # --------------------------------------------------------------
            # 4. Mood insights (explicit consent)
            # --------------------------------------------------------------
            if not external_ai_configured:
                recorder.record(
                    "SKIP",
                    "POST /v1/ai/mood-insights (explicit consent)",
                    "Gemini is not configured",
                )
            else:
                res_mood_consent = await client.post(
                    "/v1/ai/mood-insights",
                    headers=headers1,
                    json={
                        "limit": 10,
                        "include_notes": True,
                        "allow_external_ai": True,
                    },
                )
                if res_mood_consent.status_code != 200:
                    recorder.record(
                        "FAIL",
                        "POST /v1/ai/mood-insights (explicit consent)",
                        f"expected 200, got {res_mood_consent.status_code}",
                    )
                else:
                    try:
                        out = WellbeingInsightResponse.model_validate(_safe_json(res_mood_consent))
                        leaked = _contains_secret(res_mood_consent.text, secrets_to_guard)
                        if (
                            out.source in ("gemini", "fallback")
                            and out.safety_triggered is False
                            and out.disclaimer == WELLBEING_DISCLAIMER
                            and not leaked
                        ):
                            if out.source == "gemini":
                                recorder.gemini_reached.append("mood-insights")
                            recorder.record(
                                "PASS",
                                "POST /v1/ai/mood-insights (explicit consent)",
                                f"source={out.source}, fallback_reason={out.fallback_reason}",
                            )
                        else:
                            recorder.record(
                                "FAIL",
                                "POST /v1/ai/mood-insights (explicit consent)",
                                f"unexpected source={out.source} or secret leak",
                            )
                    except ValidationError:
                        recorder.record(
                            "FAIL",
                            "POST /v1/ai/mood-insights (explicit consent)",
                            "invalid schema",
                        )

            # --------------------------------------------------------------
            # 5. Journal reflection (Test A: no consent, Test B: explicit consent)
            # --------------------------------------------------------------
            res_journal_create = await client.post(
                "/v1/journal",
                headers=headers1,
                json={
                    "title": "MindSpace Automated Integration Test",
                    "content": "MindSpace automated integration test entry. Took a calm walk and practiced breathing.",
                    "mood": "calm",
                    "tags": ["automated-test", "calm"],
                },
            )
            journal_body = _safe_json(res_journal_create)
            normal_journal_id: Optional[str] = None
            if (
                res_journal_create.status_code == 201
                and isinstance(journal_body, dict)
                and journal_body.get("id")
            ):
                normal_journal_id = str(journal_body["id"])
                created_journal_ids.append(normal_journal_id)
                recorder.record("PASS", "Create synthetic journal entry", f"id={normal_journal_id}")
            else:
                recorder.record(
                    "FAIL",
                    "Create synthetic journal entry",
                    f"expected 201, got {res_journal_create.status_code}",
                )

            if normal_journal_id:
                # Test A — no consent
                res_j_no = await client.post(
                    "/v1/ai/journal-reflection",
                    headers=headers1,
                    json={"entry_id": normal_journal_id, "consent_external_ai": False},
                )
                if res_j_no.status_code != 200:
                    recorder.record(
                        "FAIL",
                        "POST /v1/ai/journal-reflection (no consent)",
                        f"expected 200, got {res_j_no.status_code}",
                    )
                else:
                    try:
                        out = WellbeingInsightResponse.model_validate(_safe_json(res_j_no))
                        if (
                            out.source == "fallback"
                            and out.fallback_reason == "consent_not_given"
                            and out.safety_triggered is False
                            and out.disclaimer == WELLBEING_DISCLAIMER
                        ):
                            recorder.record(
                                "PASS",
                                "POST /v1/ai/journal-reflection (no consent)",
                                "source=fallback, reason=consent_not_given",
                            )
                        else:
                            recorder.record(
                                "FAIL",
                                "POST /v1/ai/journal-reflection (no consent)",
                                f"unexpected source={out.source}, reason={out.fallback_reason}",
                            )
                    except ValidationError:
                        recorder.record(
                            "FAIL",
                            "POST /v1/ai/journal-reflection (no consent)",
                            "invalid schema",
                        )

                # Test B — explicit consent
                if not external_ai_configured:
                    recorder.record(
                        "SKIP",
                        "POST /v1/ai/journal-reflection (explicit consent)",
                        "Gemini is not configured",
                    )
                else:
                    res_j_yes = await client.post(
                        "/v1/ai/journal-reflection",
                        headers=headers1,
                        json={"entry_id": normal_journal_id, "consent_external_ai": True},
                    )
                    if res_j_yes.status_code != 200:
                        recorder.record(
                            "FAIL",
                            "POST /v1/ai/journal-reflection (explicit consent)",
                            f"expected 200, got {res_j_yes.status_code}",
                        )
                    else:
                        try:
                            out = WellbeingInsightResponse.model_validate(_safe_json(res_j_yes))
                            leaked = _contains_secret(res_j_yes.text, secrets_to_guard)
                            if (
                                out.source in ("gemini", "fallback")
                                and out.safety_triggered is False
                                and out.disclaimer == WELLBEING_DISCLAIMER
                                and not leaked
                            ):
                                if out.source == "gemini":
                                    recorder.gemini_reached.append("journal-reflection")
                                recorder.record(
                                    "PASS",
                                    "POST /v1/ai/journal-reflection (explicit consent)",
                                    f"source={out.source}, fallback_reason={out.fallback_reason}",
                                )
                            else:
                                recorder.record(
                                    "FAIL",
                                    "POST /v1/ai/journal-reflection (explicit consent)",
                                    f"unexpected source={out.source} or secret leak",
                                )
                        except ValidationError:
                            recorder.record(
                                "FAIL",
                                "POST /v1/ai/journal-reflection (explicit consent)",
                                "invalid schema",
                            )

            # --------------------------------------------------------------
            # 6. Crisis safeguard (synthetic fixture text)
            # --------------------------------------------------------------
            res_crisis_create = await client.post(
                "/v1/journal",
                headers=headers1,
                json={
                    "title": "MindSpace Automated Safeguard Test",
                    "content": "MindSpace automated safeguard test: having thoughts of self-harm.",
                    "mood": "sad",
                    "tags": ["automated-test"],
                },
            )
            crisis_body = _safe_json(res_crisis_create)
            crisis_journal_id: Optional[str] = None
            if (
                res_crisis_create.status_code == 201
                and isinstance(crisis_body, dict)
                and crisis_body.get("id")
            ):
                crisis_journal_id = str(crisis_body["id"])
                created_journal_ids.append(crisis_journal_id)
            else:
                recorder.record(
                    "FAIL",
                    "Crisis safeguard synthetic entry setup",
                    f"expected 201, got {res_crisis_create.status_code}",
                )

            if crisis_journal_id:
                res_crisis = await client.post(
                    "/v1/ai/journal-reflection",
                    headers=headers1,
                    json={"entry_id": crisis_journal_id, "consent_external_ai": True},
                )
                if res_crisis.status_code != 200:
                    recorder.record(
                        "FAIL",
                        "Crisis safeguard interception",
                        f"expected 200, got {res_crisis.status_code}",
                    )
                else:
                    try:
                        out = WellbeingInsightResponse.model_validate(_safe_json(res_crisis))
                        if (
                            out.source == "safety"
                            and out.safety_triggered is True
                            and out.fallback_reason == "safety_intercept"
                            and out.disclaimer == WELLBEING_DISCLAIMER
                        ):
                            recorder.record(
                                "PASS",
                                "Crisis safeguard interception",
                                "source=safety, safety_triggered=True, reason=safety_intercept",
                            )
                        else:
                            recorder.record(
                                "FAIL",
                                "Crisis safeguard interception",
                                f"unexpected source={out.source}, safety_triggered={out.safety_triggered}",
                            )
                    except ValidationError:
                        recorder.record("FAIL", "Crisis safeguard interception", "invalid schema")

            # --------------------------------------------------------------
            # 7. Cross-user journal ownership isolation
            # --------------------------------------------------------------
            if not user2_email or not user2_password:
                recorder.record(
                    "BLOCKED",
                    "Cross-user journal ownership isolation",
                    "TEST_USER2_EMAIL / TEST_USER2_PASSWORD not configured",
                )
            else:
                token2, login2_status, login2_detail = await _login_user(
                    client, user2_email, user2_password
                )
                if not token2:
                    detail2_hint = f" ({login2_detail})" if login2_detail else ""
                    recorder.record(
                        "FAIL",
                        "Cross-user journal ownership isolation",
                        f"second test account login returned HTTP {login2_status}{detail2_hint}",
                    )
                else:
                    secrets_to_guard.append(token2)
                    headers2 = _auth_headers(token2)
                    res_u2_create = await client.post(
                        "/v1/journal",
                        headers=headers2,
                        json={
                            "title": "MindSpace Isolation Test",
                            "content": "Synthetic entry owned by test account 2.",
                            "mood": "content",
                            "tags": ["automated-test"],
                        },
                    )
                    u2_body = _safe_json(res_u2_create)
                    if (
                        res_u2_create.status_code == 201
                        and isinstance(u2_body, dict)
                        and u2_body.get("id")
                    ):
                        u2_entry_id = str(u2_body["id"])
                        user2_created_journal_ids.append(u2_entry_id)

                        res_cross = await client.post(
                            "/v1/ai/journal-reflection",
                            headers=headers1,
                            json={"entry_id": u2_entry_id, "consent_external_ai": False},
                        )
                        if res_cross.status_code == 404:
                            recorder.record(
                                "PASS",
                                "Cross-user journal ownership isolation",
                                "account 1 received 404 for account 2 entry",
                            )
                        else:
                            recorder.record(
                                "FAIL",
                                "Cross-user journal ownership isolation",
                                f"expected 404, got {res_cross.status_code}",
                            )
                    else:
                        recorder.record(
                            "FAIL",
                            "Cross-user journal ownership isolation",
                            f"account 2 journal setup returned HTTP {res_u2_create.status_code}",
                        )

        finally:
            # --------------------------------------------------------------
            # Guaranteed cleanup of ONLY records created by this test run
            # --------------------------------------------------------------
            for mid in created_mood_ids:
                res_del = await client.delete(f"/v1/moods/{mid}", headers=headers1)
                if res_del.status_code not in (204, 404):
                    recorder.cleanup_failed = True
                    print(f"[CLEANUP FAIL] mood entry id={mid} status={res_del.status_code}")

            for jid in created_journal_ids:
                res_del = await client.delete(f"/v1/journal/{jid}", headers=headers1)
                if res_del.status_code not in (204, 404):
                    recorder.cleanup_failed = True
                    print(f"[CLEANUP FAIL] journal entry id={jid} status={res_del.status_code}")

            if token2:
                headers2 = _auth_headers(token2)
                for jid in user2_created_journal_ids:
                    res_del = await client.delete(f"/v1/journal/{jid}", headers=headers2)
                    if res_del.status_code not in (204, 404):
                        recorder.cleanup_failed = True
                        print(
                            f"[CLEANUP FAIL] user2 journal entry id={jid} status={res_del.status_code}"
                        )

            total_cleaned = (
                len(created_mood_ids)
                + len(created_journal_ids)
                + len(user2_created_journal_ids)
            )
            if not recorder.cleanup_failed:
                print(f"[CLEANUP] Removed {total_cleaned} synthetic test record(s).")

    _print_summary(recorder)
    return 1 if recorder.has_failures() else 0


def _print_summary(recorder: TestRecorder) -> None:
    print(
        "Summary: "
        f"PASS={recorder.counts['PASS']} "
        f"FAIL={recorder.counts['FAIL']} "
        f"SKIP={recorder.counts['SKIP']} "
        f"BLOCKED={recorder.counts['BLOCKED']}"
    )
    if recorder.gemini_reached:
        print(f"Gemini reached by: {', '.join(recorder.gemini_reached)}")


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_run_suite()))
