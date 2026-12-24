from typing import Any, Dict, Optional

import httpx
from fastapi import HTTPException, status

from app.core.config import ConfigurationError, Settings, get_settings
from app.schemas.auth import (
    AuthUserResponse,
    LoginResponse,
    SessionResponse,
    SignupResponse,
)

REQUEST_TIMEOUT_SECONDS = 10.0


def _extract_error_code(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    for key in ("error_code", "code", "error"):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip().lower()
    return ""


def _extract_error_message(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    for key in ("msg", "message", "error_description"):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip().lower()
    return ""


def _parse_json_safely(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _build_user(user_data: Dict[str, Any]) -> AuthUserResponse:
    metadata = user_data.get("user_metadata")
    display_name: Optional[str] = None
    if isinstance(metadata, dict):
        raw_name = metadata.get("display_name")
        if isinstance(raw_name, str) and raw_name.strip():
            display_name = raw_name.strip()

    email_confirmed = bool(
        user_data.get("email_confirmed_at") or user_data.get("confirmed_at")
    )

    return AuthUserResponse(
        id=str(user_data["id"]),
        email=user_data.get("email"),
        display_name=display_name,
        email_confirmed=email_confirmed,
    )


def _build_session(data: Dict[str, Any]) -> Optional[SessionResponse]:
    session_obj = data.get("session") if isinstance(data.get("session"), dict) else data
    access_token = session_obj.get("access_token")
    if not isinstance(access_token, str) or not access_token:
        return None

    return SessionResponse(
        access_token=access_token,
        refresh_token=session_obj.get("refresh_token"),
        token_type=str(session_obj.get("token_type") or "bearer"),
        expires_in=session_obj.get("expires_in"),
    )


class SupabaseAuthService:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def _headers(self, access_token: Optional[str] = None) -> Dict[str, str]:
        headers = {
            "apikey": self._settings.supabase_publishable_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if access_token:
            headers["Authorization"] = f"Bearer {access_token}"
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, str]] = None,
        access_token: Optional[str] = None,
    ) -> httpx.Response:
        url = f"{self._settings.supabase_url}{path}"
        try:
            async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
                return await client.request(
                    method=method,
                    url=url,
                    headers=self._headers(access_token=access_token),
                    json=json_body,
                    params=params,
                )
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Authentication service is currently unavailable.",
            ) from exc

    async def signup(
        self, email: str, password: str, display_name: str
    ) -> SignupResponse:
        response = await self._request(
            "POST",
            "/auth/v1/signup",
            json_body={
                "email": email,
                "password": password,
                "data": {"display_name": display_name},
            },
        )
        payload = _parse_json_safely(response)

        if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many authentication requests. Please try again later.",
            )

        if response.status_code >= 500:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Authentication service is currently unavailable.",
            )

        if response.status_code >= 400:
            error_code = _extract_error_code(payload)
            error_msg = _extract_error_message(payload)
            if (
                error_code in {"user_already_exists", "email_exists"}
                or "already registered" in error_msg
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="An account with this email already exists.",
                )
            if "password" in error_code or "weak_password" in error_code:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Password does not meet security requirements.",
                )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unable to complete signup. Please check your input.",
            )

        if not isinstance(payload, dict):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from authentication service.",
            )

        user_data = payload.get("user") if isinstance(payload.get("user"), dict) else payload
        if not isinstance(user_data, dict) or not user_data.get("id"):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from authentication service.",
            )

        user = _build_user(user_data)
        session = _build_session(payload)
        confirmation_required = session is None

        message = (
            "Signup successful. Please check your email to confirm your account."
            if confirmation_required
            else "Signup successful."
        )

        return SignupResponse(
            user=user,
            session=session,
            email_confirmation_required=confirmation_required,
            message=message,
        )

    async def login(self, email: str, password: str) -> LoginResponse:
        response = await self._request(
            "POST",
            "/auth/v1/token",
            params={"grant_type": "password"},
            json_body={"email": email, "password": password},
        )
        payload = _parse_json_safely(response)

        if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many authentication requests. Please try again later.",
            )

        if response.status_code >= 500:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Authentication service is currently unavailable.",
            )

        if response.status_code in (
            status.HTTP_400_BAD_REQUEST,
            status.HTTP_401_UNAUTHORIZED,
        ):
            error_code = _extract_error_code(payload)
            error_msg = _extract_error_message(payload)
            if error_code == "email_not_confirmed" or "email not confirmed" in error_msg:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Please confirm your email address before signing in.",
                )
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            )

        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            )

        if not isinstance(payload, dict):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from authentication service.",
            )

        user_data = payload.get("user")
        session = _build_session(payload)
        if not isinstance(user_data, dict) or not user_data.get("id") or session is None:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from authentication service.",
            )

        return LoginResponse(
            user=_build_user(user_data),
            session=session,
        )

    async def get_current_user(self, access_token: str) -> AuthUserResponse:
        response = await self._request(
            "GET",
            "/auth/v1/user",
            access_token=access_token,
        )
        payload = _parse_json_safely(response)

        if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many authentication requests. Please try again later.",
            )

        if response.status_code >= 500:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Authentication service is currently unavailable.",
            )

        if response.status_code in (
            status.HTTP_401_UNAUTHORIZED,
            status.HTTP_403_FORBIDDEN,
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired access token.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired access token.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if not isinstance(payload, dict) or not payload.get("id"):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unexpected response from authentication service.",
            )

        return _build_user(payload)


def get_auth_service() -> SupabaseAuthService:
    try:
        settings = get_settings()
    except ConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication service is not configured.",
        ) from exc
    return SupabaseAuthService(settings=settings)
