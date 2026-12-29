from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

WELLBEING_DISCLAIMER = (
    "MindSpace provides general wellbeing reflections, not medical advice, "
    "clinical diagnosis, or treatment."
)

AIProviderSource = Literal["gemini", "fallback", "safety"]
FallbackReason = Literal[
    "not_configured",
    "consent_not_given",
    "provider_timeout",
    "provider_rate_limited",
    "provider_unavailable",
    "invalid_provider_response",
    "safety_intercept",
]

MAX_SUMMARY_LENGTH = 1000
MAX_LIST_ITEMS = 5
MAX_LIST_ITEM_LENGTH = 300


def _clean_text_list(values: List[str], *, min_items: int = 0) -> List[str]:
    if len(values) > MAX_LIST_ITEMS:
        raise ValueError(f"At most {MAX_LIST_ITEMS} items are allowed.")
    cleaned: List[str] = []
    for item in values:
        text = item.strip()
        if not text:
            raise ValueError("List items cannot be blank.")
        if len(text) > MAX_LIST_ITEM_LENGTH:
            raise ValueError(
                f"Each item must be at most {MAX_LIST_ITEM_LENGTH} characters."
            )
        cleaned.append(text)
    if len(cleaned) < min_items:
        raise ValueError(f"At least {min_items} item(s) are required.")
    return cleaned


class MoodInsightsRequest(BaseModel):
    """Request to generate wellbeing reflections from the caller's recent moods.

    Extra fields (such as user_id, system_prompt, model, or api_key) are forbidden.
    External AI opt-in and mood notes inclusion both default to False.
    """

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=30, strict=True, ge=1, le=50)
    include_notes: bool = Field(default=False, strict=True)
    allow_external_ai: bool = Field(default=False, strict=True)


class JournalReflectionRequest(BaseModel):
    """Request to generate wellbeing reflections for a single private journal entry.

    Extra fields (such as user_id, system_prompt, model, or api_key) are forbidden.
    External AI consent defaults to False so private journal content is never sent
    to an external provider without explicit per-request opt-in.
    """

    model_config = ConfigDict(extra="forbid")

    entry_id: UUID
    consent_external_ai: bool = Field(default=False, strict=True)


class AIProviderOutput(BaseModel):
    """Validated structured output produced by an AI or fallback provider."""

    model_config = ConfigDict(extra="ignore")

    summary: str
    observations: List[str] = Field(default_factory=list)
    reflection_prompts: List[str]
    wellbeing_suggestions: List[str] = Field(default_factory=list)

    @field_validator("summary")
    @classmethod
    def validate_summary(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Summary cannot be blank.")
        if len(cleaned) > MAX_SUMMARY_LENGTH:
            raise ValueError(
                f"Summary must be at most {MAX_SUMMARY_LENGTH} characters."
            )
        return cleaned

    @field_validator("observations", "wellbeing_suggestions")
    @classmethod
    def validate_optional_lists(cls, value: List[str]) -> List[str]:
        return _clean_text_list(value, min_items=0)

    @field_validator("reflection_prompts")
    @classmethod
    def validate_reflection_prompts(cls, value: List[str]) -> List[str]:
        return _clean_text_list(value, min_items=1)


class WellbeingInsightResponse(BaseModel):
    summary: str
    observations: List[str] = Field(default_factory=list)
    reflection_prompts: List[str] = Field(default_factory=list)
    wellbeing_suggestions: List[str] = Field(default_factory=list)
    source: AIProviderSource
    fallback_reason: Optional[FallbackReason] = None
    safety_triggered: bool = False
    disclaimer: str = Field(default=WELLBEING_DISCLAIMER)


class AIStatusResponse(BaseModel):
    external_ai_configured: bool
    provider: Literal["gemini", "fallback"]
    fallback_available: bool = True
    disclaimer: str = Field(default=WELLBEING_DISCLAIMER)
