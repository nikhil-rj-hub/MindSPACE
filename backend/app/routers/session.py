from typing import List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status

from app.routers.auth import AuthenticatedUser, get_authenticated_user
from app.schemas.session import SessionRegistrationResponse, SessionResponse
from app.services.supabase_session import SupabaseSessionService, get_session_service

router = APIRouter(prefix="/v1/sessions", tags=["Sessions"])


@router.get("", response_model=List[SessionResponse])
async def list_sessions(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    category: Optional[str] = Query(None, min_length=1, max_length=100),
    upcoming_only: bool = Query(False),
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    session_service: SupabaseSessionService = Depends(get_session_service),
) -> List[SessionResponse]:
    cleaned_category = category.strip() if category is not None else None
    if cleaned_category == "":
        cleaned_category = None
    return await session_service.list_sessions(
        user_id=auth.user.id,
        access_token=auth.access_token,
        limit=limit,
        offset=offset,
        category=cleaned_category,
        upcoming_only=upcoming_only,
    )


@router.get(
    "/registrations/me",
    response_model=List[SessionRegistrationResponse],
)
async def list_my_registrations(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    session_service: SupabaseSessionService = Depends(get_session_service),
) -> List[SessionRegistrationResponse]:
    return await session_service.list_my_registrations(
        user_id=auth.user.id,
        access_token=auth.access_token,
        limit=limit,
        offset=offset,
    )


@router.get("/{session_id}", response_model=SessionResponse)
async def get_session(
    session_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    session_service: SupabaseSessionService = Depends(get_session_service),
) -> SessionResponse:
    return await session_service.get_session(
        user_id=auth.user.id,
        access_token=auth.access_token,
        session_id=str(session_id),
    )


@router.post(
    "/{session_id}/register",
    response_model=SessionRegistrationResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register_for_session(
    session_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    session_service: SupabaseSessionService = Depends(get_session_service),
) -> SessionRegistrationResponse:
    return await session_service.register_for_session(
        user_id=auth.user.id,
        access_token=auth.access_token,
        session_id=str(session_id),
    )


@router.delete("/{session_id}/register", status_code=status.HTTP_204_NO_CONTENT)
async def unregister_from_session(
    session_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    session_service: SupabaseSessionService = Depends(get_session_service),
) -> Response:
    await session_service.unregister_from_session(
        user_id=auth.user.id,
        access_token=auth.access_token,
        session_id=str(session_id),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
