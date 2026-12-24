from typing import Any, Dict, Optional

import httpx
from fastapi import HTTPException, status

from app.core.config import ConfigurationError, Settings, get_settings
from app.schemas.profile import ProfileResponse
from app.services.supabase_auth import REQUEST_TIMEOUT_SECONDS, _parse_json_safely


def _extract_pg_error_info(payload: Any) -> Dict[str, str]:
    if not isinstance(payload, dict):
        return {"code": "", "message": "", "details": ""}
    return {
        "code": str(payload.get("code") or "").strip(),
        "message": str(payload.get("message") or "").strip().lower(),
        "details": str(payload.get("details") or "").strip().lower(),
    }


def _build_profile(data: Dict[str, Any]) -> ProfileResponse:
    tags = data.get("tags")
    safe_tags = [str(t) for t in tags] if isinstance(tags, list) else []
    return ProfileResponse(
        id=str(data["id"]),
        username=str(data["username"]),
        display_name=str(data["display_name"]),
        avatar_url=data.get("avatar_url"),
        bio=data.get("bio"),
        tags=safe_tags,
        created_at=data.get("created_at"),
        updated_at=data.get("updated_at"),
    )


class SupabaseProfileService:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def _headers(
        self,
        access_token: str,
        *,
        prefer: Optional[str] = None,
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
                detail="Profile service is currently unavailable.",
            ) from exc

    async def create_profile(
        self,
        *,
        user_id: str,
        access_token: str,
        username: str,
        display_name: str,
    ) -> ProfileResponse:
        response = await self._request(
            "POST",
            "/rest/v1/profiles",
            access_token=access_token,
            prefer="return=representation",
            json_body={
                "id": user_id,
                "username": username,
                "display_name": display_name,
            },
        )
        payload = _parse_json_safely(response)

        if response.status_code == status.HTTP_409_CONFLICT:
            pg_err = _extract_pg_error_info(payload)
            combined = f"{pg_err['message']} {pg_err['details']}"
            if "profiles_pkey" in combined or "key (id)" in combined:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Profile already exists for this user.",
                )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username is already taken.",
            )

        if response.status_code == status.HTTP_401_UNAUTHORIZED:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired access token.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if response.status_code == status.HTTP_403_FORBIDDEN:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to create this profile.",
            )

        if response.status_code >= 500:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Profile service is currently unavailable.",
            )

        if response.status_code >= 400:
            pg_err = _extract_pg_error_info(payload)
            if pg_err["code"] == "23505":
                combined = f"{pg_err['message']} {pg_err['details']}"
                if "profiles_pkey" in combined or "key (id)" in combined:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="Profile already exists for this user.",
                    )
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Username is already taken.",
                )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unable to create profile. Please check your input.",
            )

        row: Optional[Dict[str, Any]] = None
        if isinstance(payload, list) and len(payload) > 0 and isinstance(payload[0], dict):
            row = payload[0]
        elif isinstance(payload, dict):
            row = payload

        if row is None or not row.get("id") or not row.get("username"):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from profile service.",
            )

        return _build_profile(row)

    async def get_my_profile(
        self,
        *,
        user_id: str,
        access_token: str,
    ) -> ProfileResponse:
        response = await self._request(
            "GET",
            "/rest/v1/profiles",
            access_token=access_token,
            params={
                "id": f"eq.{user_id}",
                "select": "id,username,display_name,avatar_url,bio,tags,created_at,updated_at",
                "limit": "1",
            },
        )
        payload = _parse_json_safely(response)

        if response.status_code == status.HTTP_401_UNAUTHORIZED:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired access token.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if response.status_code == status.HTTP_403_FORBIDDEN:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to access this profile.",
            )

        if response.status_code >= 500:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Profile service is currently unavailable.",
            )

        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from profile service.",
            )

        if not isinstance(payload, list):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from profile service.",
            )

        if len(payload) == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Profile not found.",
            )

        row = payload[0]
        if not isinstance(row, dict) or not row.get("id") or not row.get("username"):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from profile service.",
            )

        return _build_profile(row)


def get_profile_service() -> SupabaseProfileService:
    try:
        settings = get_settings()
    except ConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Profile service is not configured.",
        ) from exc
    return SupabaseProfileService(settings=settings)
