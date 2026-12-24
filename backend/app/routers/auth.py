from dataclasses import dataclass
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.schemas.auth import (
    AuthUserResponse,
    LoginRequest,
    LoginResponse,
    SignupRequest,
    SignupResponse,
)
from app.services.supabase_auth import SupabaseAuthService, get_auth_service

router = APIRouter(prefix="/v1/auth", tags=["Authentication"])
bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    user: AuthUserResponse
    access_token: str

    def __repr__(self) -> str:
        return f"AuthenticatedUser(user_id={self.user.id!r}, access_token='***')"


def _extract_bearer_token(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> str:
    if (
        credentials is None
        or credentials.scheme.lower() != "bearer"
        or not credentials.credentials.strip()
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization header.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return credentials.credentials.strip()


async def get_authenticated_user(
    access_token: str = Depends(_extract_bearer_token),
    auth_service: SupabaseAuthService = Depends(get_auth_service),
) -> AuthenticatedUser:
    user = await auth_service.get_current_user(access_token=access_token)
    return AuthenticatedUser(user=user, access_token=access_token)


@router.post(
    "/signup",
    response_model=SignupResponse,
    status_code=status.HTTP_201_CREATED,
)
async def signup(
    payload: SignupRequest,
    auth_service: SupabaseAuthService = Depends(get_auth_service),
) -> SignupResponse:
    return await auth_service.signup(
        email=payload.email,
        password=payload.password,
        display_name=payload.display_name,
    )


@router.post("/login", response_model=LoginResponse, status_code=status.HTTP_200_OK)
async def login(
    payload: LoginRequest,
    auth_service: SupabaseAuthService = Depends(get_auth_service),
) -> LoginResponse:
    return await auth_service.login(
        email=payload.email,
        password=payload.password,
    )


@router.get("/me", response_model=AuthUserResponse, status_code=status.HTTP_200_OK)
async def me(
    access_token: str = Depends(_extract_bearer_token),
    auth_service: SupabaseAuthService = Depends(get_auth_service),
) -> AuthUserResponse:
    return await auth_service.get_current_user(access_token=access_token)
