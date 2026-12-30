"""Automated live Supabase Sessions fixture harness.

Provisions four clearly labelled `[MINDSPACE-TEST]` synthetic sessions using
an isolated admin key (`TEST_ADMIN_SERVICE_ROLE_KEY`), fills the `full` session
fixture using synthetic account 2's own JWT, executes
`scripts/test_sessions_live.py --allow-registration-tests` (WITHOUT passing any
service-role key into the subprocess environment), and deletes ONLY the exact
synthetic session UUIDs created during this invocation in a guaranteed `finally`
block.

Usage (from `backend/`):
    .\\.venv\\Scripts\\python.exe scripts/run_sessions_live_with_fixtures.py

Required environment variables (loaded from `backend/.env` or process env):
    SUPABASE_URL                   Supabase project URL
    SUPABASE_PUBLISHABLE_KEY       Supabase publishable (anon) key
    TEST_ADMIN_SERVICE_ROLE_KEY    Admin service-role key (used ONLY here)
    TEST_USER_EMAIL                Synthetic test account 1 email
    TEST_USER_PASSWORD             Synthetic test account 1 password
    TEST_USER2_EMAIL               Synthetic test account 2 email
    TEST_USER2_PASSWORD            Synthetic test account 2 password

Security guarantees:
    - Never prints, logs, or exposes any credential, token, or API key.
    - Strips TEST_ADMIN_SERVICE_ROLE_KEY and SUPABASE_SERVICE_ROLE_KEY from the
      subprocess environment before invoking test_sessions_live.py.
    - Never modifies application code, database schema, or non-test sessions.
    - Cleanup targets only UUIDs created in this run AND enforces the
      `[MINDSPACE-TEST]` title prefix filter on DELETE.
"""

import os
import subprocess
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

load_dotenv(dotenv_path=BACKEND_DIR / ".env", override=False)

SYNTHETIC_TITLE_PREFIX = "[MINDSPACE-TEST]"
REQUEST_TIMEOUT_SECONDS = 15.0
SESSIONS_TABLE_PATH = "/rest/v1/sessions"
REGISTRATIONS_TABLE_PATH = "/rest/v1/session_registrations"
AUTH_TOKEN_PATH = "/auth/v1/token"

_STRIPPED_SUBPROCESS_ENV_KEYS = (
    "TEST_ADMIN_SERVICE_ROLE_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
)


class FixtureProvisioningError(RuntimeError):
    """Raised when synthetic session fixture setup fails."""


def _admin_headers(service_role_key: str, *, prefer: Optional[str] = None) -> Dict[str, str]:
    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    return headers


def _build_fixture_payloads(run_tag: str, now_utc: Optional[datetime] = None) -> Dict[str, Dict[str, Any]]:
    now = now_utc or datetime.now(timezone.utc)
    return {
        "upcoming": {
            "title": f"{SYNTHETIC_TITLE_PREFIX} Upcoming Available Workshop ({run_tag})",
            "description": "Synthetic automated integration test fixture (upcoming available).",
            "category": "mindspace-test-workshop",
            "starts_at": (now + timedelta(hours=24)).isoformat(),
            "ends_at": (now + timedelta(hours=25)).isoformat(),
            "organizer_name": "MindSpace Test Harness",
            "location": "Virtual Test Room",
            "image_url": None,
            "capacity": 10,
        },
        "one_seat": {
            "title": f"{SYNTHETIC_TITLE_PREFIX} One-Seat Concurrency Session ({run_tag})",
            "description": "Synthetic automated integration test fixture (1-seat concurrency).",
            "category": "mindspace-test-yoga",
            "starts_at": (now + timedelta(hours=26)).isoformat(),
            "ends_at": (now + timedelta(hours=27)).isoformat(),
            "organizer_name": "MindSpace Test Harness",
            "location": "Virtual Test Room",
            "image_url": None,
            "capacity": 1,
        },
        "full": {
            "title": f"{SYNTHETIC_TITLE_PREFIX} Full Capacity Session ({run_tag})",
            "description": "Synthetic automated integration test fixture (full 1/1 seat).",
            "category": "mindspace-test-workshop",
            "starts_at": (now + timedelta(hours=28)).isoformat(),
            "ends_at": (now + timedelta(hours=29)).isoformat(),
            "organizer_name": "MindSpace Test Harness",
            "location": "Virtual Test Room",
            "image_url": None,
            "capacity": 1,
        },
        "ended": {
            "title": f"{SYNTHETIC_TITLE_PREFIX} Ended Session Fixture ({run_tag})",
            "description": "Synthetic automated integration test fixture (already ended).",
            "category": "mindspace-test-workshop",
            "starts_at": (now - timedelta(hours=2)).isoformat(),
            "ends_at": (now - timedelta(hours=1)).isoformat(),
            "organizer_name": "MindSpace Test Harness",
            "location": "Virtual Test Room",
            "image_url": None,
            "capacity": 10,
        },
    }


def _safe_json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _create_session_row(
    client: httpx.Client,
    *,
    supabase_url: str,
    service_role_key: str,
    payload: Dict[str, Any],
) -> str:
    title = str(payload.get("title") or "")
    if not title.startswith(SYNTHETIC_TITLE_PREFIX):
        raise FixtureProvisioningError(
            "Refusing to create session without required synthetic title prefix."
        )

    response = client.post(
        f"{supabase_url}{SESSIONS_TABLE_PATH}",
        headers=_admin_headers(service_role_key, prefer="return=representation"),
        params={"select": "id,title"},
        json=payload,
    )
    if response.status_code not in (200, 201):
        raise FixtureProvisioningError(
            f"Failed to provision synthetic session (HTTP {response.status_code})."
        )
    body = _safe_json(response)
    if not isinstance(body, list) or len(body) == 0 or not isinstance(body[0], dict):
        raise FixtureProvisioningError("Unexpected response while creating synthetic session.")
    session_id = body[0].get("id")
    if not isinstance(session_id, str) or not session_id.strip():
        raise FixtureProvisioningError("Created synthetic session missing id.")
    return session_id.strip()


def _fill_session_with_user2(
    client: httpx.Client,
    *,
    supabase_url: str,
    publishable_key: str,
    user2_email: str,
    user2_password: str,
    full_session_id: str,
) -> None:
    """Authenticate User 2 via Supabase Auth and occupy the 1/1 seat under RLS."""
    auth_resp = client.post(
        f"{supabase_url}{AUTH_TOKEN_PATH}",
        params={"grant_type": "password"},
        headers={
            "apikey": publishable_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        json={"email": user2_email, "password": user2_password},
    )
    if auth_resp.status_code != 200:
        raise FixtureProvisioningError(
            f"Failed to authenticate synthetic account 2 for full-session setup (HTTP {auth_resp.status_code})."
        )
    auth_body = _safe_json(auth_resp)
    access_token = auth_body.get("access_token") if isinstance(auth_body, dict) else None
    user_obj = auth_body.get("user") if isinstance(auth_body, dict) else None
    user2_id = user_obj.get("id") if isinstance(user_obj, dict) else None
    if not isinstance(access_token, str) or not access_token or not isinstance(user2_id, str):
        raise FixtureProvisioningError("Unexpected auth response for synthetic account 2.")

    reg_resp = client.post(
        f"{supabase_url}{REGISTRATIONS_TABLE_PATH}",
        headers={
            "apikey": publishable_key,
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Prefer": "return=representation",
        },
        params={"select": "id,session_id"},
        json={"session_id": full_session_id, "user_id": user2_id},
    )
    if reg_resp.status_code not in (200, 201):
        raise FixtureProvisioningError(
            f"Failed to register synthetic account 2 for full session fixture (HTTP {reg_resp.status_code})."
        )


def cleanup_created_sessions(
    client: httpx.Client,
    *,
    supabase_url: str,
    service_role_key: str,
    created_session_ids: List[str],
) -> Tuple[int, List[str]]:
    """Delete ONLY sessions created by this run whose titles match [MINDSPACE-TEST].

    Returns (deleted_count, failed_session_ids). Never silently skips failures.
    """
    deleted_count = 0
    failed_ids: List[str] = []

    for session_id in created_session_ids:
        try:
            # First verify the target row exists and carries the synthetic prefix.
            check_resp = client.get(
                f"{supabase_url}{SESSIONS_TABLE_PATH}",
                headers=_admin_headers(service_role_key),
                params={"id": f"eq.{session_id}", "select": "id,title", "limit": "1"},
            )
            if check_resp.status_code != 200:
                failed_ids.append(session_id)
                print(
                    f"[CLEANUP FAIL] Could not verify session id={session_id} "
                    f"(HTTP {check_resp.status_code})"
                )
                continue

            rows = _safe_json(check_resp)
            if not isinstance(rows, list) or len(rows) == 0:
                failed_ids.append(session_id)
                print(f"[CLEANUP FAIL] Session id={session_id} not found during cleanup verification")
                continue

            row_title = rows[0].get("title") if isinstance(rows[0], dict) else None
            if not isinstance(row_title, str) or not row_title.startswith(SYNTHETIC_TITLE_PREFIX):
                failed_ids.append(session_id)
                print(
                    f"[CLEANUP REFUSED] Session id={session_id} does not match "
                    f"synthetic prefix {SYNTHETIC_TITLE_PREFIX}"
                )
                continue

            # Delete with BOTH id and synthetic title prefix filter.
            del_resp = client.delete(
                f"{supabase_url}{SESSIONS_TABLE_PATH}",
                headers=_admin_headers(service_role_key, prefer="return=representation"),
                params={
                    "id": f"eq.{session_id}",
                    "title": f"like.{SYNTHETIC_TITLE_PREFIX}*",
                    "select": "id",
                },
            )
            del_rows = _safe_json(del_resp)
            if (
                del_resp.status_code not in (200, 204)
                or not isinstance(del_rows, list)
                or len(del_rows) != 1
            ):
                failed_ids.append(session_id)
                print(
                    f"[CLEANUP FAIL] Failed to delete synthetic session id={session_id} "
                    f"(HTTP {del_resp.status_code})"
                )
                continue

            deleted_count += 1
        except httpx.HTTPError:
            failed_ids.append(session_id)
            print(f"[CLEANUP FAIL] Network error deleting synthetic session id={session_id}")

    return deleted_count, failed_ids


def build_sanitized_subprocess_env(
    base_env: Dict[str, str],
    *,
    full_session_id: str,
    ended_session_id: str,
    one_seat_session_id: str,
) -> Dict[str, str]:
    """Build subprocess environment with admin service-role keys neutralized.

    Setting stripped keys to empty strings (rather than omitting them) prevents
    the child process's `load_dotenv(..., override=False)` from reloading the
    service-role key from `backend/.env` while keeping the value empty/falsy.
    """
    stripped_upper = {key.upper() for key in _STRIPPED_SUBPROCESS_ENV_KEYS}
    child_env = {
        k: v for k, v in base_env.items() if k.upper() not in stripped_upper
    }
    for key in _STRIPPED_SUBPROCESS_ENV_KEYS:
        child_env[key] = ""
    child_env["TEST_FULL_SESSION_ID"] = full_session_id
    child_env["TEST_ENDED_SESSION_ID"] = ended_session_id
    child_env["TEST_ONE_SEAT_SESSION_ID"] = one_seat_session_id
    return child_env


def run_workflow() -> int:
    supabase_url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    publishable_key = os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()
    service_role_key = os.getenv("TEST_ADMIN_SERVICE_ROLE_KEY", "").strip()
    user1_email = os.getenv("TEST_USER_EMAIL", "").strip()
    user1_password = os.getenv("TEST_USER_PASSWORD", "").strip()
    user2_email = os.getenv("TEST_USER2_EMAIL", "").strip()
    user2_password = os.getenv("TEST_USER2_PASSWORD", "").strip()

    missing = [
        name
        for name, val in (
            ("SUPABASE_URL", supabase_url),
            ("SUPABASE_PUBLISHABLE_KEY", publishable_key),
            ("TEST_ADMIN_SERVICE_ROLE_KEY", service_role_key),
            ("TEST_USER_EMAIL", user1_email),
            ("TEST_USER_PASSWORD", user1_password),
            ("TEST_USER2_EMAIL", user2_email),
            ("TEST_USER2_PASSWORD", user2_password),
        )
        if not val
    ]
    if missing:
        print(f"[BLOCKED] Missing required environment variable(s): {', '.join(missing)}")
        return 1

    run_tag = uuid.uuid4().hex[:8]
    payloads = _build_fixture_payloads(run_tag)
    created_session_ids: List[str] = []
    fixture_ids: Dict[str, str] = {}
    workflow_exit_code = 1
    cleanup_failed = False

    with httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS) as client:
        try:
            for key in ("upcoming", "one_seat", "full", "ended"):
                session_id = _create_session_row(
                    client,
                    supabase_url=supabase_url,
                    service_role_key=service_role_key,
                    payload=payloads[key],
                )
                created_session_ids.append(session_id)
                fixture_ids[key] = session_id
                print(f"[FIXTURE] Provisioned {key} synthetic session id={session_id}")

            _fill_session_with_user2(
                client,
                supabase_url=supabase_url,
                publishable_key=publishable_key,
                user2_email=user2_email,
                user2_password=user2_password,
                full_session_id=fixture_ids["full"],
            )
            print(f"[FIXTURE] Occupied 1/1 seat on full session id={fixture_ids['full']}")

            child_env = build_sanitized_subprocess_env(
                dict(os.environ),
                full_session_id=fixture_ids["full"],
                ended_session_id=fixture_ids["ended"],
                one_seat_session_id=fixture_ids["one_seat"],
            )

            live_script = BACKEND_DIR / "scripts" / "test_sessions_live.py"
            result = subprocess.run(
                [sys.executable, str(live_script), "--allow-registration-tests"],
                cwd=str(BACKEND_DIR),
                env=child_env,
                check=False,
            )
            workflow_exit_code = result.returncode
        except FixtureProvisioningError as exc:
            print(f"[FAIL   ] Fixture provisioning failed: {exc}")
            workflow_exit_code = 1
        except httpx.HTTPError:
            print("[FAIL   ] Network error during fixture provisioning.")
            workflow_exit_code = 1
        finally:
            if created_session_ids:
                deleted_count, failed_ids = cleanup_created_sessions(
                    client,
                    supabase_url=supabase_url,
                    service_role_key=service_role_key,
                    created_session_ids=created_session_ids,
                )
                if failed_ids:
                    cleanup_failed = True
                    print(
                        f"[CLEANUP] Deleted {deleted_count}/{len(created_session_ids)} "
                        f"synthetic session(s); failed ids={', '.join(failed_ids)}"
                    )
                else:
                    print(
                        f"[CLEANUP] Successfully deleted all {deleted_count} "
                        "synthetic test session(s)."
                    )

    if cleanup_failed:
        return 1
    return workflow_exit_code


if __name__ == "__main__":
    raise SystemExit(run_workflow())
