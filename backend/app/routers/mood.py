from typing import List
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status

from app.routers.auth import AuthenticatedUser, get_authenticated_user
from app.schemas.mood import MoodCreateRequest, MoodEntryResponse, MoodUpdateRequest
from app.services.supabase_mood import SupabaseMoodService, get_mood_service

router = APIRouter(prefix="/v1/moods", tags=["Moods"])


@router.post(
    "",
    response_model=MoodEntryResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_mood(
    payload: MoodCreateRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    mood_service: SupabaseMoodService = Depends(get_mood_service),
) -> MoodEntryResponse:
    body = payload.model_dump(exclude_none=True)
    if "recorded_at" in body:
        body["recorded_at"] = payload.recorded_at.isoformat()
    return await mood_service.create_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        body=body,
    )


@router.get("", response_model=List[MoodEntryResponse])
async def list_moods(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    mood_service: SupabaseMoodService = Depends(get_mood_service),
) -> List[MoodEntryResponse]:
    return await mood_service.list_entries(
        user_id=auth.user.id,
        access_token=auth.access_token,
        limit=limit,
        offset=offset,
    )


@router.get("/{mood_id}", response_model=MoodEntryResponse)
async def get_mood(
    mood_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    mood_service: SupabaseMoodService = Depends(get_mood_service),
) -> MoodEntryResponse:
    return await mood_service.get_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        mood_id=str(mood_id),
    )


@router.patch("/{mood_id}", response_model=MoodEntryResponse)
async def update_mood(
    mood_id: UUID,
    payload: MoodUpdateRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    mood_service: SupabaseMoodService = Depends(get_mood_service),
) -> MoodEntryResponse:
    return await mood_service.update_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        mood_id=str(mood_id),
        # Only fields the client actually sent; null clears intensity/notes.
        changes=payload.model_dump(exclude_unset=True),
    )


@router.delete("/{mood_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mood(
    mood_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    mood_service: SupabaseMoodService = Depends(get_mood_service),
) -> Response:
    await mood_service.delete_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        mood_id=str(mood_id),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
