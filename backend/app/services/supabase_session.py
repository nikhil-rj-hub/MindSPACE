from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set

import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError

from app.core.config import ConfigurationError, Settings, get_settings
from app.schemas.session import SessionRegistrationResponse, SessionResponse
from app.services.supabase_auth import REQUEST_TIMEOUT_SECONDS, _parse_json_safely

SESSIONS_TABLE_PATH = "/rest/v1/sessions"
REGISTRATIONS_TABLE_PATH = "/rest/v1/session_registrations"

SESSION_SELECT_COLUMNS = (
    "id,title,description,category,starts_at,ends_at,"
    "organizer_name,location,image_url,capacity,created_at"
)
REGISTRATION_SELECT_COLUMNS = "id,session_id,registered_at"


def _unavailable() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Sessions service is currently unavailable.",
    )


def _unexpected() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Unexpected response from sessions service.",
    )


def _extract_pg_error_info(payload: Any) -> Dict[str, str]:
    if not isinstance(payload, dict):
        return {"code": "", "message": ""}
    return {
        "code": str(payload.get("code") or "").strip(),
        "message": str(payload.get("message") or "").strip().lower(),
    }


def _build_session(row: Any, *, registered_by_me: bool = False) -> SessionResponse:
    if not isinstance(row, dict):
        raise _unexpected()
    try:
        return SessionResponse(
            id=str(row["id"]),
            title=row["title"],
            description=row["description"],
            category=row["category"],
            starts_at=str(row["starts_at"]),
            ends_at=str(row["ends_at"]),
            organizer_name=row["organizer_name"],
            location=row.get("location"),
            image_url=row.get("image_url"),
            capacity=row.get("capacity"),
            created_at=str(row["created_at"]),
            registered_by_me=registered_by_me,
        )
    except (KeyError, TypeError, ValidationError) as exc:
        raise _unexpected() from exc


def _build_registration(row: Any) -> SessionRegistrationResponse:
    if not isinstance(row, dict):
        raise _unexpected()
    try:
        return SessionRegistrationResponse(
            id=str(row["id"]),
            session_id=str(row["session_id"]),
            registered_at=str(row["registered_at"]),
        )
    except (KeyError, TypeError, ValidationError) as exc:
        raise _unexpected() from exc


def _raise_for_common_error(response: httpx.Response) -> None:
    code = response.status_code
    if code < 400:
        return
    if code == status.HTTP_401_UNAUTHORIZED:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired access token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if code == status.HTTP_403_FORBIDDEN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to perform this action.",
        )
    if code >= 500:
        raise _unavailable()


class SupabaseSessionService:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def _headers(
        self, access_token: str, *, prefer: Optional[str] = None
    ) -> Dict[str, str]:
        headers = {
            "apikey": self._settings.supabase_publishable_key,
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        access_token: str,
        json_body: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, str]] = None,
        prefer: Optional[str] = None,
    ) -> httpx.Response:
        url = f"{self._settings.supabase_url}{path}"
        try:
            async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
                return await client.request(
                    method=method,
                    url=url,
                    headers=self._headers(access_token, prefer=prefer),
                    json=json_body,
                    params=params,
                )
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Sessions service is currently unavailable.",
            ) from exc

    async def _get_registered_session_ids(
        self,
        *,
        user_id: str,
        access_token: str,
        session_ids: List[str],
    ) -> Set[str]:
        if not session_ids:
            return set()
        response = await self._request(
            "GET",
            REGISTRATIONS_TABLE_PATH,
            access_token=access_token,
            params={
                "user_id": f"eq.{user_id}",
                "session_id": f"in.({','.join(session_ids)})",
                "select": "session_id",
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()
        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        registered: Set[str] = set()
        for row in payload:
            if not isinstance(row, dict) or not row.get("session_id"):
                raise _unexpected()
            registered.add(str(row["session_id"]))
        return registered

    async def list_sessions(
        self,
        *,
        user_id: str,
        access_token: str,
        limit: int,
        offset: int,
        category: Optional[str] = None,
        upcoming_only: bool = False,
    ) -> List[SessionResponse]:
        params: Dict[str, str] = {
            "select": SESSION_SELECT_COLUMNS,
            "order": "starts_at.asc,id.asc",
            "limit": str(limit),
            "offset": str(offset),
        }
        if category:
            params["category"] = f"eq.{category}"
        if upcoming_only:
            params["ends_at"] = f"gt.{datetime.now(timezone.utc).isoformat()}"

        response = await self._request(
            "GET",
            SESSIONS_TABLE_PATH,
            access_token=access_token,
            params=params,
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            return []

        session_ids: List[str] = []
        for row in payload:
            if not isinstance(row, dict) or not row.get("id"):
                raise _unexpected()
            session_ids.append(str(row["id"]))

        registered_ids = await self._get_registered_session_ids(
            user_id=user_id,
            access_token=access_token,
            session_ids=session_ids,
        )

        return [
            _build_session(row, registered_by_me=str(row["id"]) in registered_ids)
            for row in payload
        ]

    async def get_session(
        self,
        *,
        user_id: str,
        access_token: str,
        session_id: str,
    ) -> SessionResponse:
        response = await self._request(
            "GET",
            SESSIONS_TABLE_PATH,
            access_token=access_token,
            params={
                "id": f"eq.{session_id}",
                "select": SESSION_SELECT_COLUMNS,
                "limit": "1",
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Session not found.",
            )

        row = payload[0]
        if not isinstance(row, dict) or not row.get("id"):
            raise _unexpected()

        registered_ids = await self._get_registered_session_ids(
            user_id=user_id,
            access_token=access_token,
            session_ids=[str(row["id"])],
        )
        return _build_session(row, registered_by_me=str(row["id"]) in registered_ids)

    async def list_my_registrations(
        self,
        *,
        user_id: str,
        access_token: str,
        limit: int,
        offset: int,
    ) -> List[SessionRegistrationResponse]:
        response = await self._request(
            "GET",
            REGISTRATIONS_TABLE_PATH,
            access_token=access_token,
            params={
                "user_id": f"eq.{user_id}",
                "select": REGISTRATION_SELECT_COLUMNS,
                "order": "registered_at.desc,id.desc",
                "limit": str(limit),
                "offset": str(offset),
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        return [_build_registration(row) for row in payload]

    async def register_for_session(
        self,
        *,
        user_id: str,
        access_token: str,
        session_id: str,
    ) -> SessionRegistrationResponse:
        # Concurrency, capacity, session-end check (enforce_session_capacity
        # trigger with FOR UPDATE lock), and duplicate prevention (unique
        # (session_id, user_id)) are enforced atomically in PostgreSQL.
        response = await self._request(
            "POST",
            REGISTRATIONS_TABLE_PATH,
            access_token=access_token,
            prefer="return=representation",
            json_body={"session_id": session_id, "user_id": user_id},
            params={"select": REGISTRATION_SELECT_COLUMNS},
        )
        _raise_for_common_error(response)
        payload = _parse_json_safely(response)

        if response.status_code in (
            status.HTTP_400_BAD_REQUEST,
            status.HTTP_409_CONFLICT,
        ):
            pg_err = _extract_pg_error_info(payload)
            pg_code = pg_err["code"]
            pg_msg = pg_err["message"]

            if pg_code == "23503":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Session not found.",
                )
            if pg_code == "23505" or (
                response.status_code == status.HTTP_409_CONFLICT
                and pg_code != "P0001"
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="You are already registered for this session.",
                )
            if pg_code == "P0001":
                if "session is full" in pg_msg:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="This session is full.",
                    )
                if "session has already ended" in pg_msg:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="This session has already ended.",
                    )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unable to register for this session.",
            )

        if response.status_code >= 400:
            raise _unexpected()

        if not isinstance(payload, list) or len(payload) == 0:
            raise _unexpected()

        return _build_registration(payload[0])

    async def unregister_from_session(
        self,
        *,
        user_id: str,
        access_token: str,
        session_id: str,
    ) -> None:
        response = await self._request(
            "DELETE",
            REGISTRATIONS_TABLE_PATH,
            access_token=access_token,
            prefer="return=representation",
            params={
                "session_id": f"eq.{session_id}",
                "user_id": f"eq.{user_id}",
                "select": "id",
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Registration not found.",
            )


def get_session_service() -> SupabaseSessionService:
    try:
        settings = get_settings()
    except ConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sessions service is not configured.",
        ) from exc
    return SupabaseSessionService(settings=settings)
