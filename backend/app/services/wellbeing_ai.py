import threading
import time
from collections import deque
from typing import Deque, Dict, Optional

from fastapi import HTTPException, status

from app.core.config import ConfigurationError, Settings, get_settings
from app.schemas.ai import (
    WELLBEING_DISCLAIMER,
    AIProviderOutput,
    AIStatusResponse,
    FallbackReason,
    JournalReflectionRequest,
    MoodInsightsRequest,
    WellbeingInsightResponse,
)
from app.services.ai_provider import (
    AIProviderError,
    CrisisSafeguardTriggered,
    FallbackAIProvider,
    GeminiAIProvider,
    JournalReflectionContext,
    MoodReflectionContext,
    MoodSummaryItem,
    build_crisis_safety_response,
    screen_texts_for_crisis,
)
from app.services.supabase_journal import SupabaseJournalService
from app.services.supabase_mood import SupabaseMoodService

RATE_LIMIT_WINDOW_SECONDS = 60.0


class SlidingWindowRateLimiter:
    """Process-local, thread-safe per-user sliding-window rate limiter.

    NOTE: State is kept in process memory and resets on server restart. For
    multi-worker deployments, replace with a shared store such as Redis.
    """

    def __init__(self, window_seconds: float = RATE_LIMIT_WINDOW_SECONDS) -> None:
        self._window_seconds = window_seconds
        self._lock = threading.Lock()
        self._buckets: Dict[str, Deque[float]] = {}

    def check_and_record(self, user_key: str, limit: int) -> None:
        now = time.monotonic()
        cutoff = now - self._window_seconds

        with self._lock:
            bucket = self._buckets.get(user_key)
            if bucket is None:
                bucket = deque()
                self._buckets[user_key] = bucket

            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= limit:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many AI reflection requests. Please wait a moment and try again.",
                )

            bucket.append(now)

            # Opportunistic cleanup of stale empty buckets if map grows large.
            if len(self._buckets) > 1000:
                stale_keys = [
                    k
                    for k, dq in self._buckets.items()
                    if not dq or dq[-1] <= cutoff
                ]
                for k in stale_keys:
                    del self._buckets[k]

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


_default_rate_limiter = SlidingWindowRateLimiter()


def reset_rate_limiter() -> None:
    """Reset the process-local AI rate limiter (intended for tests)."""
    _default_rate_limiter.reset()


def _to_response(
    output: AIProviderOutput,
    *,
    source: str,
    fallback_reason: Optional[FallbackReason] = None,
) -> WellbeingInsightResponse:
    return WellbeingInsightResponse(
        summary=output.summary,
        observations=output.observations,
        reflection_prompts=output.reflection_prompts,
        wellbeing_suggestions=output.wellbeing_suggestions,
        source=source,  # type: ignore[arg-type]
        fallback_reason=fallback_reason,
        safety_triggered=False,
        disclaimer=WELLBEING_DISCLAIMER,
    )


class WellbeingAIService:
    """Orchestrates consent enforcement, crisis screening, rate limiting, and AI fallback."""

    def __init__(
        self,
        *,
        settings: Settings,
        mood_service: SupabaseMoodService,
        journal_service: SupabaseJournalService,
        fallback_provider: Optional[FallbackAIProvider] = None,
        gemini_provider: Optional[GeminiAIProvider] = None,
        rate_limiter: Optional[SlidingWindowRateLimiter] = None,
    ) -> None:
        self._settings = settings
        self._mood_service = mood_service
        self._journal_service = journal_service
        self._fallback_provider = fallback_provider or FallbackAIProvider()
        self._gemini_provider = gemini_provider
        if self._gemini_provider is None and settings.gemini_api_key:
            self._gemini_provider = GeminiAIProvider(
                api_key=settings.gemini_api_key,
                model=settings.gemini_model,
                timeout_seconds=settings.ai_timeout_seconds,
            )
        self._rate_limiter = rate_limiter or _default_rate_limiter

    def get_status(self) -> AIStatusResponse:
        configured = self._gemini_provider is not None
        return AIStatusResponse(
            external_ai_configured=configured,
            provider="gemini" if configured else "fallback",
            fallback_available=True,
            disclaimer=WELLBEING_DISCLAIMER,
        )

    async def generate_mood_insights(
        self,
        *,
        user_id: str,
        access_token: str,
        request: MoodInsightsRequest,
    ) -> WellbeingInsightResponse:
        self._rate_limiter.check_and_record(
            user_id, self._settings.ai_rate_limit_per_minute
        )

        entries = await self._mood_service.list_entries(
            user_id=user_id,
            access_token=access_token,
            limit=request.limit,
            offset=0,
        )

        items = [
            MoodSummaryItem(
                mood=entry.mood,
                intensity=entry.intensity,
                recorded_at=entry.recorded_at,
                notes=entry.notes if request.include_notes else None,
            )
            for entry in entries
        ]
        context = MoodReflectionContext(
            items=items,
            include_notes=request.include_notes,
        )

        # Supplementary crisis safeguard runs on included free text even when
        # external AI is disabled.
        if request.include_notes and screen_texts_for_crisis(
            item.notes for item in context.items
        ):
            return build_crisis_safety_response()

        if not request.allow_external_ai:
            fallback_out = await self._fallback_provider.generate_mood_reflection(context)
            return _to_response(
                fallback_out,
                source="fallback",
                fallback_reason="consent_not_given",
            )

        if self._gemini_provider is None:
            fallback_out = await self._fallback_provider.generate_mood_reflection(context)
            return _to_response(
                fallback_out,
                source="fallback",
                fallback_reason="not_configured",
            )

        try:
            gemini_out = await self._gemini_provider.generate_mood_reflection(context)
            return _to_response(gemini_out, source="gemini", fallback_reason=None)
        except CrisisSafeguardTriggered:
            return build_crisis_safety_response()
        except AIProviderError as exc:
            fallback_out = await self._fallback_provider.generate_mood_reflection(context)
            return _to_response(
                fallback_out,
                source="fallback",
                fallback_reason=exc.reason,
            )

    async def generate_journal_reflection(
        self,
        *,
        user_id: str,
        access_token: str,
        request: JournalReflectionRequest,
    ) -> WellbeingInsightResponse:
        self._rate_limiter.check_and_record(
            user_id, self._settings.ai_rate_limit_per_minute
        )

        entry = await self._journal_service.get_entry(
            user_id=user_id,
            access_token=access_token,
            entry_id=str(request.entry_id),
        )

        context = JournalReflectionContext(
            entry_date=entry.entry_date,
            mood=entry.mood,
            tags=list(entry.tags),
            title=entry.title,
            content=entry.content,
        )

        # Supplementary crisis safeguard runs before any external call and even
        # when external AI consent is false.
        if screen_texts_for_crisis((context.title, context.content)):
            return build_crisis_safety_response()

        if not request.consent_external_ai:
            fallback_out = await self._fallback_provider.generate_journal_reflection(
                context
            )
            return _to_response(
                fallback_out,
                source="fallback",
                fallback_reason="consent_not_given",
            )

        if self._gemini_provider is None:
            fallback_out = await self._fallback_provider.generate_journal_reflection(
                context
            )
            return _to_response(
                fallback_out,
                source="fallback",
                fallback_reason="not_configured",
            )

        try:
            gemini_out = await self._gemini_provider.generate_journal_reflection(context)
            return _to_response(gemini_out, source="gemini", fallback_reason=None)
        except CrisisSafeguardTriggered:
            return build_crisis_safety_response()
        except AIProviderError as exc:
            fallback_out = await self._fallback_provider.generate_journal_reflection(
                context
            )
            return _to_response(
                fallback_out,
                source="fallback",
                fallback_reason=exc.reason,
            )


def get_wellbeing_ai_service() -> WellbeingAIService:
    try:
        settings = get_settings()
    except ConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI service is not configured.",
        ) from exc
    return WellbeingAIService(
        settings=settings,
        mood_service=SupabaseMoodService(settings=settings),
        journal_service=SupabaseJournalService(settings=settings),
    )
