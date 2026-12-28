from typing import List
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status

from app.routers.auth import AuthenticatedUser, get_authenticated_user
from app.schemas.post import (
    PostCreateRequest,
    PostLikeResponse,
    PostResponse,
    PostUpdateRequest,
)
from app.services.supabase_post import SupabasePostService, get_post_service

router = APIRouter(prefix="/v1/posts", tags=["Social Feed"])


@router.post(
    "",
    response_model=PostResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_post(
    payload: PostCreateRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    post_service: SupabasePostService = Depends(get_post_service),
) -> PostResponse:
    return await post_service.create_post(
        user_id=auth.user.id,
        access_token=auth.access_token,
        content=payload.content,
    )


@router.get("", response_model=List[PostResponse])
async def list_posts(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    post_service: SupabasePostService = Depends(get_post_service),
) -> List[PostResponse]:
    return await post_service.list_posts(
        user_id=auth.user.id,
        access_token=auth.access_token,
        limit=limit,
        offset=offset,
    )


@router.get("/{post_id}", response_model=PostResponse)
async def get_post(
    post_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    post_service: SupabasePostService = Depends(get_post_service),
) -> PostResponse:
    return await post_service.get_post(
        user_id=auth.user.id,
        access_token=auth.access_token,
        post_id=str(post_id),
    )


@router.patch("/{post_id}", response_model=PostResponse)
async def update_post(
    post_id: UUID,
    payload: PostUpdateRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    post_service: SupabasePostService = Depends(get_post_service),
) -> PostResponse:
    return await post_service.update_post(
        user_id=auth.user.id,
        access_token=auth.access_token,
        post_id=str(post_id),
        changes=payload.model_dump(exclude_unset=True),
    )


@router.delete("/{post_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_post(
    post_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    post_service: SupabasePostService = Depends(get_post_service),
) -> Response:
    await post_service.delete_post(
        user_id=auth.user.id,
        access_token=auth.access_token,
        post_id=str(post_id),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{post_id}/like",
    response_model=PostLikeResponse,
    status_code=status.HTTP_201_CREATED,
)
async def like_post(
    post_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    post_service: SupabasePostService = Depends(get_post_service),
) -> PostLikeResponse:
    return await post_service.like_post(
        user_id=auth.user.id,
        access_token=auth.access_token,
        post_id=str(post_id),
    )


@router.delete("/{post_id}/like", status_code=status.HTTP_204_NO_CONTENT)
async def unlike_post(
    post_id: UUID,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    post_service: SupabasePostService = Depends(get_post_service),
) -> Response:
    await post_service.unlike_post(
        user_id=auth.user.id,
        access_token=auth.access_token,
        post_id=str(post_id),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
