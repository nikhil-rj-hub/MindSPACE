"""Automated live Supabase integration test suite for the MindSpace Sessions API.

Usage (from `backend/`):
    # Safe read-only live tests (default):
    .\\.venv\\Scripts\\python.exe scripts/test_sessions_live.py

    # Opt-in state-changing registration, trigger-fixture, and concurrency tests:
    .\\.venv\\Scripts\\python.exe scripts/test_sessions_live.py --allow-registration-tests

Required environment variables (loaded from `backend/.env` or process env):
    SUPABASE_URL                 Supabase project URL
    SUPABASE_PUBLISHABLE_KEY     Supabase publishable (anon) key
    TEST_USER_EMAIL              Synthetic test account 1 email
    TEST_USER_PASSWORD           Synthetic test account 1 password

Optional environment variables for fixture & concurrency checks:
    TEST_FULL_SESSION_ID         UUID of a dedicated full synthetic test session
    TEST_ENDED_SESSION_ID        UUID of a dedicated ended synthetic test session
    TEST_ONE_SEAT_SESSION_ID     UUID of a dedicated 1-seat synthetic test session
    TEST_USER2_EMAIL             Synthetic test account 2 email (concurrency test)
    TEST_USER2_PASSWORD          Synthetic test account 2 password (concurrency test)

Security guarantees:
    - Never prints or logs credentials, access tokens, emails, or API keys.
    - Never uses a service-role key or bypasses RLS.
    - Never modifies or deletes sessions.
    - Never unregisters pre-existing registrations; cleans up only registrations
      created during the test run via try/finally.
"""

import argparse
import asyncio
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# Importing app.core.config loads backend/.env with override=False.
from app.core.config import ConfigurationError, get_settings  # noqa: E402
from app.main import app  # noqa: E402

REQUEST_TIMEOUT_SECONDS = 15.0


class TestRecorder:
    def __init__(self) -> None:
        self.counts: Dict[str, int] = {"PASS": 0, "FAIL": 0, "SKIP": 0, "BLOCKED": 0}
        self.cleanup_performed: bool = False
        self.cleanup_failed: bool = False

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


def _safe_detail_lower(res: httpx.Response) -> str:
    body = _safe_json(res)
    if isinstance(body, dict) and isinstance(body.get("detail"), str):
        return body["detail"].strip().lower()
    return ""


def _safe_parse_iso_utc(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        normalized = value.replace("Z", "+00:00")
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _is_valid_uuid(value: str) -> bool:
    try:
        UUID(value)
        return True
    except (ValueError, TypeError):
        return False


def _auth_headers(token: str) -> Dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _login_user(
    client: httpx.AsyncClient, email: str, password: str
) -> Tuple[Optional[str], int]:
    res = await client.post(
        "/v1/auth/login",
        json={"email": email, "password": password},
    )
    if res.status_code != 200:
        return None, res.status_code
    body = _safe_json(res)
    session = body.get("session") if isinstance(body, dict) else None
    token = session.get("access_token") if isinstance(session, dict) else None
    return (token if isinstance(token, str) and token else None), res.status_code


async def _run_read_only_tests(
    client: httpx.AsyncClient,
    token: str,
    rec: TestRecorder,
) -> List[Dict[str, Any]]:
    headers = _auth_headers(token)
    sessions: List[Dict[str, Any]] = []

    # 1. GET /v1/sessions
    res = await client.get("/v1/sessions", headers=headers)
    body = _safe_json(res)
    if res.status_code == 200 and isinstance(body, list):
        required_keys = {
            "id",
            "title",
            "description",
            "category",
            "starts_at",
            "ends_at",
            "organizer_name",
            "created_at",
            "registered_by_me",
        }
        schema_ok = all(
            isinstance(item, dict) and required_keys.issubset(item.keys())
            for item in body
        )
        if schema_ok:
            sessions = body
            rec.record("PASS", "GET /v1/sessions", f"returned {len(sessions)} session(s)")
        else:
            rec.record(
                "FAIL",
                "GET /v1/sessions",
                "response item missing required schema fields or malformed",
            )
    else:
        rec.record(
            "FAIL",
            "GET /v1/sessions",
            f"unexpected status {res.status_code} or non-list JSON body",
        )

    # 2. GET /v1/sessions?upcoming_only=true
    now_utc = datetime.now(timezone.utc)
    res = await client.get(
        "/v1/sessions", params={"upcoming_only": "true"}, headers=headers
    )
    upcoming = _safe_json(res)
    if res.status_code == 200 and isinstance(upcoming, list):
        all_valid = True
        for item in upcoming:
            if not isinstance(item, dict):
                all_valid = False
                break
            ends_at = _safe_parse_iso_utc(item.get("ends_at"))
            if ends_at is None or (ends_at - now_utc).total_seconds() < -5:
                all_valid = False
                break
        if all_valid:
            rec.record(
                "PASS",
                "GET /v1/sessions?upcoming_only=true",
                f"returned {len(upcoming)} upcoming session(s)",
            )
        else:
            rec.record(
                "FAIL",
                "GET /v1/sessions?upcoming_only=true",
                "returned malformed item or session whose ends_at is in the past",
            )
    else:
        rec.record(
            "FAIL",
            "GET /v1/sessions?upcoming_only=true",
            f"unexpected status {res.status_code} or non-list JSON body",
        )

    # 3. Category filtering
    if sessions and isinstance(sessions[0].get("category"), str):
        sample_category = sessions[0]["category"]
        res = await client.get(
            "/v1/sessions", params={"category": sample_category}, headers=headers
        )
        filtered = _safe_json(res)
        if res.status_code == 200 and isinstance(filtered, list):
            if all(
                isinstance(item, dict) and item.get("category") == sample_category
                for item in filtered
            ):
                rec.record(
                    "PASS",
                    "GET /v1/sessions?category=...",
                    f"returned {len(filtered)} matching session(s)",
                )
            else:
                rec.record(
                    "FAIL",
                    "GET /v1/sessions?category=...",
                    "returned malformed item or non-matching category",
                )
        else:
            rec.record(
                "FAIL",
                "GET /v1/sessions?category=...",
                f"unexpected status {res.status_code} or non-list JSON body",
            )
    else:
        rec.record(
            "BLOCKED",
            "GET /v1/sessions?category=...",
            "database contains no sessions to test category filtering",
        )

    # 4. Pagination (limit=1, offset=0)
    res = await client.get(
        "/v1/sessions", params={"limit": 1, "offset": 0}, headers=headers
    )
    paged = _safe_json(res)
    if res.status_code == 200 and isinstance(paged, list) and len(paged) <= 1:
        rec.record(
            "PASS",
            "GET /v1/sessions pagination (limit=1, offset=0)",
            f"returned {len(paged)} item(s)",
        )
    else:
        rec.record(
            "FAIL",
            "GET /v1/sessions pagination (limit=1, offset=0)",
            f"unexpected status {res.status_code} or invalid paginated body",
        )

    # 5. GET /v1/sessions/{session_id}
    if sessions and isinstance(sessions[0].get("id"), str):
        sample_id = sessions[0]["id"]
        res = await client.get(f"/v1/sessions/{sample_id}", headers=headers)
        single = _safe_json(res)
        if (
            res.status_code == 200
            and isinstance(single, dict)
            and single.get("id") == sample_id
        ):
            rec.record("PASS", "GET /v1/sessions/{session_id}", "retrieved single session")
        else:
            rec.record(
                "FAIL",
                "GET /v1/sessions/{session_id}",
                f"unexpected status {res.status_code} or malformed session object",
            )
    else:
        rec.record(
            "BLOCKED",
            "GET /v1/sessions/{session_id}",
            "database contains no sessions to retrieve by ID",
        )

    # 6. GET /v1/sessions/registrations/me
    res = await client.get("/v1/sessions/registrations/me", headers=headers)
    regs = _safe_json(res)
    if res.status_code == 200 and isinstance(regs, list):
        reg_keys = {"id", "session_id", "registered_at"}
        if all(isinstance(r, dict) and reg_keys.issubset(r.keys()) for r in regs):
            rec.record(
                "PASS",
                "GET /v1/sessions/registrations/me",
                f"returned {len(regs)} registration(s)",
            )
        else:
            rec.record(
                "FAIL",
                "GET /v1/sessions/registrations/me",
                "registration item missing required fields or malformed",
            )
    else:
        rec.record(
            "FAIL",
            "GET /v1/sessions/registrations/me",
            f"unexpected status {res.status_code} or non-list JSON body",
        )

    return sessions


async def _run_registration_lifecycle_test(
    client: httpx.AsyncClient,
    token: str,
    rec: TestRecorder,
) -> None:
    headers = _auth_headers(token)
    now_utc = datetime.now(timezone.utc)

    # Explicitly query upcoming sessions with max supported page size (100).
    res = await client.get(
        "/v1/sessions",
        params={"upcoming_only": "true", "limit": 100, "offset": 0},
        headers=headers,
    )
    upcoming = _safe_json(res)
    if res.status_code != 200 or not isinstance(upcoming, list):
        rec.record(
            "FAIL",
            "Registration lifecycle candidate lookup",
            f"unexpected status {res.status_code} or non-list JSON body",
        )
        return

    # Only pick an upcoming session where this test user is NOT already registered.
    candidate: Optional[Dict[str, Any]] = None
    for s in upcoming:
        if not isinstance(s, dict):
            continue
        ends_at = _safe_parse_iso_utc(s.get("ends_at"))
        if (
            s.get("registered_by_me") is False
            and isinstance(s.get("id"), str)
            and ends_at is not None
            and ends_at > now_utc
        ):
            candidate = s
            break

    if candidate is None:
        rec.record(
            "BLOCKED",
            "Registration lifecycle test",
            "no unregistered upcoming session available (refusing to touch pre-existing registrations)",
        )
        return

    session_id = candidate["id"]
    created_by_test = False

    try:
        # Step 1: Register
        reg_res = await client.post(
            f"/v1/sessions/{session_id}/register", headers=headers
        )
        if reg_res.status_code == 201:
            body = _safe_json(reg_res)
            created_by_test = True
            if (
                isinstance(body, dict)
                and body.get("session_id") == session_id
                and isinstance(body.get("id"), str)
            ):
                rec.record("PASS", "POST /v1/sessions/{id}/register", "registration created")
            else:
                rec.record(
                    "FAIL",
                    "POST /v1/sessions/{id}/register",
                    "201 response missing expected registration fields",
                )
        elif reg_res.status_code == 409:
            detail = _safe_detail_lower(reg_res)
            if "full" in detail:
                rec.record(
                    "PASS",
                    "POST /v1/sessions/{id}/register (session full)",
                    "returned expected HTTP 409 (full)",
                )
            else:
                rec.record(
                    "FAIL",
                    "POST /v1/sessions/{id}/register",
                    "returned HTTP 409 without full-session detail on unregistered candidate",
                )
            return
        elif reg_res.status_code == 400:
            detail = _safe_detail_lower(reg_res)
            if "ended" in detail:
                rec.record(
                    "PASS",
                    "POST /v1/sessions/{id}/register (session ended)",
                    "returned expected HTTP 400 (ended)",
                )
            else:
                rec.record(
                    "FAIL",
                    "POST /v1/sessions/{id}/register",
                    "returned HTTP 400 without ended-session detail",
                )
            return
        else:
            rec.record(
                "FAIL",
                "POST /v1/sessions/{id}/register",
                f"unexpected status {reg_res.status_code}",
            )
            return

        # Step 2: Duplicate registration -> 409
        dup_res = await client.post(
            f"/v1/sessions/{session_id}/register", headers=headers
        )
        if dup_res.status_code == 409:
            rec.record("PASS", "Duplicate registration returns 409", "status 409 confirmed")
        else:
            rec.record(
                "FAIL",
                "Duplicate registration returns 409",
                f"expected 409, got {dup_res.status_code}",
            )

        # Step 3: Unregister -> 204
        del_res = await client.delete(
            f"/v1/sessions/{session_id}/register", headers=headers
        )
        if del_res.status_code == 204:
            created_by_test = False
            rec.cleanup_performed = True
            rec.record("PASS", "DELETE /v1/sessions/{id}/register", "unregistered cleanly (204)")
        else:
            rec.record(
                "FAIL",
                "DELETE /v1/sessions/{id}/register",
                f"expected 204, got {del_res.status_code}",
            )
            return

        # Step 4: Verify gone
        verify_res = await client.get(f"/v1/sessions/{session_id}", headers=headers)
        verify_body = _safe_json(verify_res)
        if (
            verify_res.status_code == 200
            and isinstance(verify_body, dict)
            and verify_body.get("registered_by_me") is False
        ):
            rec.record("PASS", "Verify registration removed", "registered_by_me is False")
        else:
            rec.record(
                "FAIL",
                "Verify registration removed",
                f"unexpected status {verify_res.status_code} or registration still present",
            )

        # Step 5: Repeat unregister -> 404
        repeat_res = await client.delete(
            f"/v1/sessions/{session_id}/register", headers=headers
        )
        if repeat_res.status_code == 404:
            rec.record("PASS", "Repeated unregister returns 404", "status 404 confirmed")
        else:
            rec.record(
                "FAIL",
                "Repeated unregister returns 404",
                f"expected 404, got {repeat_res.status_code}",
            )
    finally:
        if created_by_test:
            cleanup_res = await client.delete(
                f"/v1/sessions/{session_id}/register", headers=headers
            )
            if cleanup_res.status_code in (204, 404):
                rec.cleanup_performed = True
            else:
                rec.cleanup_failed = True
                rec.record(
                    "FAIL",
                    "Cleanup test registration",
                    f"failed with status {cleanup_res.status_code}",
                )


async def _run_trigger_fixture_tests(
    client: httpx.AsyncClient,
    token: str,
    rec: TestRecorder,
) -> None:
    headers = _auth_headers(token)

    full_id = os.getenv("TEST_FULL_SESSION_ID", "").strip()
    if not full_id:
        rec.record(
            "BLOCKED",
            "Trigger P0001: full session -> 409",
            "TEST_FULL_SESSION_ID not configured (requires admin-provisioned full synthetic fixture)",
        )
    elif not _is_valid_uuid(full_id):
        rec.record(
            "FAIL",
            "Trigger P0001: full session -> 409",
            "TEST_FULL_SESSION_ID is not a valid UUID",
        )
    else:
        created_unexpectedly = False
        try:
            res = await client.post(f"/v1/sessions/{full_id}/register", headers=headers)
            if res.status_code == 201:
                created_unexpectedly = True
                rec.record(
                    "FAIL",
                    "Trigger P0001: full session -> 409",
                    "expected 409 (full), got 201 (fixture was not full)",
                )
            elif res.status_code == 409:
                detail = _safe_detail_lower(res)
                if "full" in detail:
                    rec.record(
                        "PASS",
                        "Trigger P0001: full session -> 409",
                        "returned HTTP 409 with full-session detail",
                    )
                else:
                    rec.record(
                        "FAIL",
                        "Trigger P0001: full session -> 409",
                        "returned HTTP 409 without full-session detail (possible duplicate registration)",
                    )
            else:
                rec.record(
                    "FAIL",
                    "Trigger P0001: full session -> 409",
                    f"expected 409, got {res.status_code}",
                )
        finally:
            if created_unexpectedly:
                cleanup = await client.delete(
                    f"/v1/sessions/{full_id}/register", headers=headers
                )
                if cleanup.status_code in (204, 404):
                    rec.cleanup_performed = True
                else:
                    rec.cleanup_failed = True
                    rec.record(
                        "FAIL",
                        "Cleanup unexpected full-fixture registration",
                        f"cleanup returned status {cleanup.status_code}",
                    )

    ended_id = os.getenv("TEST_ENDED_SESSION_ID", "").strip()
    if not ended_id:
        rec.record(
            "BLOCKED",
            "Trigger P0001: ended session -> 400",
            "TEST_ENDED_SESSION_ID not configured (requires admin-provisioned ended synthetic fixture)",
        )
    elif not _is_valid_uuid(ended_id):
        rec.record(
            "FAIL",
            "Trigger P0001: ended session -> 400",
            "TEST_ENDED_SESSION_ID is not a valid UUID",
        )
    else:
        created_unexpectedly = False
        try:
            res = await client.post(f"/v1/sessions/{ended_id}/register", headers=headers)
            if res.status_code == 201:
                created_unexpectedly = True
                rec.record(
                    "FAIL",
                    "Trigger P0001: ended session -> 400",
                    "expected 400 (ended), got 201 (fixture had not ended)",
                )
            elif res.status_code == 400:
                detail = _safe_detail_lower(res)
                if "ended" in detail:
                    rec.record(
                        "PASS",
                        "Trigger P0001: ended session -> 400",
                        "returned HTTP 400 with ended-session detail",
                    )
                else:
                    rec.record(
                        "FAIL",
                        "Trigger P0001: ended session -> 400",
                        "returned HTTP 400 without ended-session detail",
                    )
            else:
                rec.record(
                    "FAIL",
                    "Trigger P0001: ended session -> 400",
                    f"expected 400, got {res.status_code}",
                )
        finally:
            if created_unexpectedly:
                cleanup = await client.delete(
                    f"/v1/sessions/{ended_id}/register", headers=headers
                )
                if cleanup.status_code in (204, 404):
                    rec.cleanup_performed = True
                else:
                    rec.cleanup_failed = True
                    rec.record(
                        "FAIL",
                        "Cleanup unexpected ended-fixture registration",
                        f"cleanup returned status {cleanup.status_code}",
                    )


async def _run_concurrency_test(
    client: httpx.AsyncClient,
    token1: str,
    rec: TestRecorder,
) -> None:
    one_seat_id = os.getenv("TEST_ONE_SEAT_SESSION_ID", "").strip()
    user2_email = os.getenv("TEST_USER2_EMAIL", "").strip()
    user2_password = os.getenv("TEST_USER2_PASSWORD", "").strip()

    missing = []
    if not one_seat_id:
        missing.append("TEST_ONE_SEAT_SESSION_ID")
    if not user2_email:
        missing.append("TEST_USER2_EMAIL")
    if not user2_password:
        missing.append("TEST_USER2_PASSWORD")

    if missing:
        rec.record(
            "BLOCKED",
            "Concurrent 1-seat registration test",
            f"missing prerequisite env var(s): {', '.join(missing)}",
        )
        return

    if not _is_valid_uuid(one_seat_id):
        rec.record(
            "FAIL",
            "Concurrent 1-seat registration test",
            "TEST_ONE_SEAT_SESSION_ID is not a valid UUID",
        )
        return

    token2, login2_status = await _login_user(client, user2_email, user2_password)
    if not token2:
        rec.record(
            "FAIL",
            "Concurrent 1-seat registration test",
            f"second synthetic test account login failed (status {login2_status})",
        )
        return

    # Precondition check: verify neither account is already registered.
    for idx, tok in ((1, token1), (2, token2)):
        pre_res = await client.get(
            f"/v1/sessions/{one_seat_id}", headers=_auth_headers(tok)
        )
        if pre_res.status_code == 404:
            rec.record(
                "BLOCKED",
                "Concurrent 1-seat registration test",
                "TEST_ONE_SEAT_SESSION_ID does not exist",
            )
            return
        pre_body = _safe_json(pre_res)
        if (
            pre_res.status_code != 200
            or not isinstance(pre_body, dict)
            or not isinstance(pre_body.get("registered_by_me"), bool)
        ):
            rec.record(
                "FAIL",
                "Concurrent 1-seat registration test",
                f"precondition check failed for test account {idx} (status {pre_res.status_code})",
            )
            return
        if pre_body["registered_by_me"] is True:
            rec.record(
                "BLOCKED",
                "Concurrent 1-seat registration test",
                f"test account {idx} is already registered; refusing to alter pre-existing registration",
            )
            return

    succeeded_tokens: List[str] = []
    try:
        res1, res2 = await asyncio.gather(
            client.post(
                f"/v1/sessions/{one_seat_id}/register", headers=_auth_headers(token1)
            ),
            client.post(
                f"/v1/sessions/{one_seat_id}/register", headers=_auth_headers(token2)
            ),
        )
        if res1.status_code == 201:
            succeeded_tokens.append(token1)
        if res2.status_code == 201:
            succeeded_tokens.append(token2)

        statuses = sorted([res1.status_code, res2.status_code])
        rejected = res2 if res1.status_code == 201 else res1
        if (
            len(succeeded_tokens) == 1
            and statuses == [201, 409]
            and "full" in _safe_detail_lower(rejected)
        ):
            rec.record(
                "PASS",
                "Concurrent 1-seat registration test",
                "exactly 1 succeeded (201) and 1 rejected as full (409)",
            )
        else:
            rec.record(
                "FAIL",
                "Concurrent 1-seat registration test",
                f"unexpected outcome statuses={statuses}",
            )
    finally:
        for tok in succeeded_tokens:
            cleanup = await client.delete(
                f"/v1/sessions/{one_seat_id}/register", headers=_auth_headers(tok)
            )
            if cleanup.status_code in (204, 404):
                rec.cleanup_performed = True
            else:
                rec.cleanup_failed = True
                rec.record(
                    "FAIL",
                    "Concurrency test cleanup",
                    f"cleanup returned status {cleanup.status_code}",
                )


async def run_suite(allow_registration_tests: bool) -> int:
    rec = TestRecorder()

    # 1. Verify base Supabase configuration (never log values).
    try:
        get_settings()
    except ConfigurationError as exc:
        rec.record("BLOCKED", "Base Supabase config", str(exc))
        _print_summary(rec)
        return 0

    email = os.getenv("TEST_USER_EMAIL", "").strip()
    password = os.getenv("TEST_USER_PASSWORD", "").strip()
    missing_creds = [
        name
        for name, val in (
            ("TEST_USER_EMAIL", email),
            ("TEST_USER_PASSWORD", password),
        )
        if not val
    ]
    if missing_creds:
        rec.record(
            "BLOCKED",
            "Live authentication",
            f"missing required env var(s): {', '.join(missing_creds)}",
        )
        rec.record("BLOCKED", "Read-only Sessions live tests", "requires authenticated test user")
        if allow_registration_tests:
            rec.record("BLOCKED", "Registration lifecycle tests", "requires authenticated test user")
            rec.record("BLOCKED", "Trigger P0001 fixture tests", "requires authenticated test user")
            rec.record("BLOCKED", "Concurrent 1-seat test", "requires authenticated test user")
        else:
            rec.record(
                "SKIP",
                "State-changing registration/trigger/concurrency tests",
                "pass --allow-registration-tests to enable",
            )
        _print_summary(rec)
        return 0

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://mindspace.local",
        timeout=REQUEST_TIMEOUT_SECONDS,
    ) as client:
        token, login_status = await _login_user(client, email, password)
        if not token:
            rec.record("FAIL", "Live authentication", f"login failed with status {login_status}")
            _print_summary(rec)
            return 1
        rec.record("PASS", "Live authentication", "verified token acquired")

        await _run_read_only_tests(client, token, rec)

        if not allow_registration_tests:
            rec.record(
                "SKIP",
                "Registration lifecycle, trigger P0001, and concurrency tests",
                "state-changing tests disabled by default; pass --allow-registration-tests to opt in",
            )
        else:
            await _run_registration_lifecycle_test(client, token, rec)
            await _run_trigger_fixture_tests(client, token, rec)
            await _run_concurrency_test(client, token, rec)

    _print_summary(rec)
    return 1 if rec.has_failures() else 0


def _print_summary(rec: TestRecorder) -> None:
    print(
        "\nSummary: "
        f"PASS={rec.counts['PASS']} "
        f"FAIL={rec.counts['FAIL']} "
        f"SKIP={rec.counts['SKIP']} "
        f"BLOCKED={rec.counts['BLOCKED']}"
    )
    if rec.cleanup_performed:
        print("Cleanup: completed for all test-created registrations.")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Automated live Supabase integration tests for the MindSpace Sessions API."
    )
    parser.add_argument(
        "--allow-registration-tests",
        action="store_true",
        help="Opt in to state-changing registration, trigger-fixture, and concurrency tests.",
    )
    args = parser.parse_args()
    return asyncio.run(run_suite(allow_registration_tests=args.allow_registration_tests))


if __name__ == "__main__":
    raise SystemExit(main())
