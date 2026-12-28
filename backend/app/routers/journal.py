from typing import List
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status

from app.routers.auth import AuthenticatedUser, get_authenticated_user
from app.schemas.journal import (
    JournalCreateRequest,
    JournalEntryResponse,
    JournalUpdateRequest,
)
from app.services.supabase_journal import SupabaseJournalService, get_journal_service

router = APIRouter(prefix="/v1/journal", tags=["Journal"])


@router.post(
    "",
    response_model=JournalEntryResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_journal_entry(
    payload: JournalCreateRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    journal_service: SupabaseJournalService = Depends(get_journal_service),
) -> JournalEntryResponse:
    body = payload.model_dump(exclude_none=True)
    if "entry_date" in body and payload.entry_date is not None:
        body["entry_date"] = payload.entry_date.isoformat()
    return await journal_service.create_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        body=body,
    )


@router.get("", response_model=List[JournalEntryResponse])
async def list_journal_entries(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    journal_service: SupabaseJournalService = Depends(get_journal_service),
) -> List[JournalEntryResponse]:
    return await journal_service.list_entries(
        user_id=auth.user.id,
        access_token=auth.access_token,
        limit=limit,
        offset=offset,
    )


@router.get("/{entry_id}", response_model=JournalEntryResponse)
async def get_journal_entry(
    entry_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    journal_service: SupabaseJournalService = Depends(get_journal_service),
) -> JournalEntryResponse:
    return await journal_service.get_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        entry_id=str(entry_id),
    )


@router.patch("/{entry_id}", response_model=JournalEntryResponse)
async def update_journal_entry(
    entry_id: UUID,
    payload: JournalUpdateRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    journal_service: SupabaseJournalService = Depends(get_journal_service),
) -> JournalEntryResponse:
    changes = payload.model_dump(exclude_unset=True)
    if "entry_date" in changes and payload.entry_date is not None:
        changes["entry_date"] = payload.entry_date.isoformat()
    return await journal_service.update_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        entry_id=str(entry_id),
        changes=changes,
    )


@router.delete("/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_journal_entry(
    entry_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    journal_service: SupabaseJournalService = Depends(get_journal_service),
) -> Response:
    await journal_service.delete_entry(
        user_id=auth.user.id,
        access_token=auth.access_token,
        entry_id=str(entry_id),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
