from fastapi import APIRouter, Depends, status

from app.routers.auth import AuthenticatedUser, get_authenticated_user
from app.schemas.ai import (
    AIStatusResponse,
    JournalReflectionRequest,
    MoodInsightsRequest,
    WellbeingInsightResponse,
)
from app.services.wellbeing_ai import WellbeingAIService, get_wellbeing_ai_service

router = APIRouter(prefix="/v1/ai", tags=["Wellbeing AI"])


@router.get(
    "/status",
    response_model=AIStatusResponse,
    status_code=status.HTTP_200_OK,
)
async def ai_status(
    _auth: AuthenticatedUser = Depends(get_authenticated_user),
    ai_service: WellbeingAIService = Depends(get_wellbeing_ai_service),
) -> AIStatusResponse:
    return ai_service.get_status()


@router.post(
    "/mood-insights",
    response_model=WellbeingInsightResponse,
    status_code=status.HTTP_200_OK,
)
async def mood_insights(
    payload: MoodInsightsRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    ai_service: WellbeingAIService = Depends(get_wellbeing_ai_service),
) -> WellbeingInsightResponse:
    return await ai_service.generate_mood_insights(
        user_id=auth.user.id,
        access_token=auth.access_token,
        request=payload,
    )


@router.post(
    "/journal-reflection",
    response_model=WellbeingInsightResponse,
    status_code=status.HTTP_200_OK,
)
async def journal_reflection(
    payload: JournalReflectionRequest,
    auth: AuthenticatedUser = Depends(get_authenticated_user),
    ai_service: WellbeingAIService = Depends(get_wellbeing_ai_service),
) -> WellbeingInsightResponse:
    return await ai_service.generate_journal_reflection(
        user_id=auth.user.id,
        access_token=auth.access_token,
        request=payload,
    )
