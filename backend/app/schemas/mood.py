from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

# Must match the CHECK constraint mood_entries_mood_valid in the migration.
MoodValue = Literal["angry", "sad", "meh", "content", "calm", "tired", "happy", "loved"]

MAX_NOTES_LENGTH = 2000

# Tolerance for minor client/server clock differences when a client supplies
# recorded_at. Anything further in the future is rejected.
MAX_FUTURE_SKEW = timedelta(minutes=5)


def _utc_now() -> datetime:
    # Separate function so tests can freeze time.
    return datetime.now(timezone.utc)


def _clean_notes(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_NOTES_LENGTH:
        raise ValueError(f"Notes must be at most {MAX_NOTES_LENGTH} characters.")
    return cleaned


class MoodCreateRequest(BaseModel):
    # Unknown fields (including any client-supplied user_id) are ignored.
    model_config = ConfigDict(extra="ignore")

    mood: MoodValue
    intensity: Optional[int] = Field(default=None, strict=True, ge=1, le=10)
    notes: Optional[str] = None
    recorded_at: Optional[AwareDatetime] = None

    @field_validator("notes")
    @classmethod
    def validate_notes(cls, value: Optional[str]) -> Optional[str]:
        return _clean_notes(value)

    @field_validator("recorded_at")
    @classmethod
    def validate_recorded_at(cls, value: Optional[datetime]) -> Optional[datetime]:
        if value is not None and value > _utc_now() + MAX_FUTURE_SKEW:
            raise ValueError("recorded_at cannot be more than 5 minutes in the future.")
        return value


class MoodUpdateRequest(BaseModel):
    """Partial update. Only fields present in the request body are changed.

    `intensity` and `notes` may be set to null to clear them; `mood` cannot.
    """

    model_config = ConfigDict(extra="ignore")

    mood: Optional[MoodValue] = None
    intensity: Optional[int] = Field(default=None, strict=True, ge=1, le=10)
    notes: Optional[str] = None

    @field_validator("notes")
    @classmethod
    def validate_notes(cls, value: Optional[str]) -> Optional[str]:
        return _clean_notes(value)

    @model_validator(mode="after")
    def validate_update(self) -> "MoodUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one of mood, intensity or notes must be provided.")
        if "mood" in self.model_fields_set and self.mood is None:
            raise ValueError("Mood cannot be null.")
        return self


class MoodEntryResponse(BaseModel):
    id: str
    mood: MoodValue
    intensity: Optional[int] = None
    notes: Optional[str] = None
    recorded_at: str
