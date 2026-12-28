from typing import Any, Dict, List, Optional

import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError

from app.core.config import ConfigurationError, Settings, get_settings
from app.schemas.journal import JournalEntryResponse
from app.services.supabase_auth import REQUEST_TIMEOUT_SECONDS, _parse_json_safely

TABLE_PATH = "/rest/v1/journal_entries"
SELECT_COLUMNS = "id,title,content,mood,tags,entry_date,created_at,updated_at"


def _unavailable() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Journal service is currently unavailable.",
    )


def _unexpected() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Unexpected response from journal service.",
    )


def _build_entry(row: Any) -> JournalEntryResponse:
    if not isinstance(row, dict):
        raise _unexpected()
    raw_tags = row.get("tags")
    if raw_tags is not None and not isinstance(raw_tags, list):
        raise _unexpected()
    try:
        return JournalEntryResponse(
            id=str(row["id"]),
            title=row.get("title"),
            content=row["content"],
            mood=row.get("mood"),
            tags=[str(t) for t in raw_tags] if isinstance(raw_tags, list) else [],
            entry_date=str(row["entry_date"]),
            created_at=str(row["created_at"]),
            updated_at=str(row["updated_at"]),
        )
    except (KeyError, TypeError, ValidationError) as exc:
        raise _unexpected() from exc


def _raise_for_error(response: httpx.Response) -> None:
    """Map PostgREST error statuses to safe API errors. No-op on success."""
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
    if code in (status.HTTP_400_BAD_REQUEST, status.HTTP_409_CONFLICT):
        # e.g. CHECK constraint violation (23514) -- raw details are never exposed.
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid journal entry data.",
        )
    raise _unexpected()


def _first_row_or_404(payload: Any) -> Any:
    if not isinstance(payload, list):
        raise _unexpected()
    if len(payload) == 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Journal entry not found.",
        )
    return payload[0]


def _first_row_or_502_for_insert(payload: Any) -> Any:
    if not isinstance(payload, list) or len(payload) == 0:
        raise _unexpected()
    return payload[0]


class SupabaseJournalService:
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
        *,
        access_token: str,
        json_body: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, str]] = None,
        prefer: Optional[str] = None,
    ) -> httpx.Response:
        url = f"{self._settings.supabase_url}{TABLE_PATH}"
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
                detail="Journal service is currently unavailable.",
            ) from exc

    async def create_entry(
        self,
        *,
        user_id: str,
        access_token: str,
        body: Dict[str, Any],
    ) -> JournalEntryResponse:
        # user_id is always the verified identity; RLS (journal_entries_insert_own)
        # independently enforces user_id = auth.uid().
        response = await self._request(
            "POST",
            access_token=access_token,
            prefer="return=representation",
            json_body={**body, "user_id": user_id},
            params={"select": SELECT_COLUMNS},
        )
        _raise_for_error(response)
        payload = _parse_json_safely(response)
        return _build_entry(_first_row_or_502_for_insert(payload))

    async def list_entries(
        self,
        *,
        user_id: str,
        access_token: str,
        limit: int,
        offset: int,
    ) -> List[JournalEntryResponse]:
        response = await self._request(
            "GET",
            access_token=access_token,
            params={
                "user_id": f"eq.{user_id}",
                "select": SELECT_COLUMNS,
                "order": "entry_date.desc,created_at.desc,id.desc",
                "limit": str(limit),
                "offset": str(offset),
            },
        )
        _raise_for_error(response)
        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        return [_build_entry(row) for row in payload]

    async def get_entry(
        self, *, user_id: str, access_token: str, entry_id: str
    ) -> JournalEntryResponse:
        response = await self._request(
            "GET",
            access_token=access_token,
            params={
                "id": f"eq.{entry_id}",
                "user_id": f"eq.{user_id}",
                "select": SELECT_COLUMNS,
                "limit": "1",
            },
        )
        _raise_for_error(response)
        return _build_entry(_first_row_or_404(_parse_json_safely(response)))

    async def update_entry(
        self,
        *,
        user_id: str,
        access_token: str,
        entry_id: str,
        changes: Dict[str, Any],
    ) -> JournalEntryResponse:
        # Filtering by both id and user_id plus RLS (journal_entries_update_own)
        # ensures another user's entry returns 404 without revealing its existence.
        response = await self._request(
            "PATCH",
            access_token=access_token,
            prefer="return=representation",
            json_body=changes,
            params={
                "id": f"eq.{entry_id}",
                "user_id": f"eq.{user_id}",
                "select": SELECT_COLUMNS,
            },
        )
        _raise_for_error(response)
        return _build_entry(_first_row_or_404(_parse_json_safely(response)))

    async def delete_entry(
        self, *, user_id: str, access_token: str, entry_id: str
    ) -> None:
        response = await self._request(
            "DELETE",
            access_token=access_token,
            prefer="return=representation",
            params={
                "id": f"eq.{entry_id}",
                "user_id": f"eq.{user_id}",
                "select": "id",
            },
        )
        _raise_for_error(response)
        _first_row_or_404(_parse_json_safely(response))


def get_journal_service() -> SupabaseJournalService:
    try:
        settings = get_settings()
    except ConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Journal service is not configured.",
        ) from exc
    return SupabaseJournalService(settings=settings)
