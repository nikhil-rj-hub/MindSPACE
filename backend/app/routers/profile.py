from fastapi import APIRouter, Depends, status

from app.routers.auth import AuthenticatedUser, get_authenticated_user
from app.schemas.profile import ProfileCreateRequest, ProfileResponse
from app.services.supabase_profile import SupabaseProfileService, get_profile_service

router = APIRouter(prefix="/v1/profile", tags=["Profile"])


@router.post(
    "",
    response_model=ProfileResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_profile(
    payload: ProfileCreateRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    profile_service: SupabaseProfileService = Depends(get_profile_service),
) -> ProfileResponse:
    return await profile_service.create_profile(
        user_id=auth.user.id,
        access_token=auth.access_token,
        username=payload.username,
        display_name=payload.display_name,
    )


@router.get(
    "/me",
    response_model=ProfileResponse,
    status_code=status.HTTP_200_OK,
)
async def get_my_profile(
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    profile_service: SupabaseProfileService = Depends(get_profile_service),
) -> ProfileResponse:
    return await profile_service.get_my_profile(
        user_id=auth.user.id,
        access_token=auth.access_token,
    )
