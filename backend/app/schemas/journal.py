from datetime import date
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.mood import MoodValue

MAX_TITLE_LENGTH = 200
MAX_CONTENT_LENGTH = 20000
MAX_TAGS_COUNT = 20
MAX_TAG_LENGTH = 30


def _clean_title(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_TITLE_LENGTH:
        raise ValueError(f"Title must be at most {MAX_TITLE_LENGTH} characters.")
    return cleaned


def _validate_content(value: str) -> str:
    if not value.strip():
        raise ValueError("Content cannot be blank.")
    if len(value) > MAX_CONTENT_LENGTH:
        raise ValueError(f"Content must be at most {MAX_CONTENT_LENGTH} characters.")
    return value


def _validate_tags(value: List[str]) -> List[str]:
    if len(value) > MAX_TAGS_COUNT:
        raise ValueError(f"At most {MAX_TAGS_COUNT} tags are allowed.")

    cleaned_tags: List[str] = []
    seen_lower = set()
    for raw_tag in value:
        cleaned = raw_tag.strip()
        if not cleaned:
            raise ValueError("Tags cannot be blank.")
        if len(cleaned) > MAX_TAG_LENGTH:
            raise ValueError(f"Each tag must be at most {MAX_TAG_LENGTH} characters.")
        lowered = cleaned.lower()
        if lowered in seen_lower:
            raise ValueError("Duplicate tags are not allowed (case-insensitive).")
        seen_lower.add(lowered)
        cleaned_tags.append(cleaned)

    return cleaned_tags


class JournalCreateRequest(BaseModel):
    # Unknown fields (including any client-supplied user_id or id) are ignored.
    model_config = ConfigDict(extra="ignore")

    title: Optional[str] = None
    content: str
    mood: Optional[MoodValue] = None
    tags: List[str] = Field(default_factory=list)
    entry_date: Optional[date] = None

    @field_validator("title")
    @classmethod
    def validate_title(cls, value: Optional[str]) -> Optional[str]:
        return _clean_title(value)

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: str) -> str:
        return _validate_content(value)

    @field_validator("tags")
    @classmethod
    def validate_tags(cls, value: List[str]) -> List[str]:
        return _validate_tags(value)


class JournalUpdateRequest(BaseModel):
    """Partial update. Only fields present in the request body are changed.

    `title` and `mood` may be set to null to clear them; `content`, `tags`, and
    `entry_date` cannot be null (use `tags: []` to clear tags).
    """

    model_config = ConfigDict(extra="ignore")

    title: Optional[str] = None
    content: Optional[str] = None
    mood: Optional[MoodValue] = None
    tags: Optional[List[str]] = None
    entry_date: Optional[date] = None

    @field_validator("title")
    @classmethod
    def validate_title(cls, value: Optional[str]) -> Optional[str]:
        return _clean_title(value)

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return _validate_content(value)

    @field_validator("tags")
    @classmethod
    def validate_tags(cls, value: Optional[List[str]]) -> Optional[List[str]]:
        if value is None:
            return None
        return _validate_tags(value)

    @model_validator(mode="after")
    def validate_update(self) -> "JournalUpdateRequest":
        if not self.model_fields_set:
            raise ValueError(
                "At least one of title, content, mood, tags or entry_date must be provided."
            )
        if "content" in self.model_fields_set and self.content is None:
            raise ValueError("Content cannot be null.")
        if "tags" in self.model_fields_set and self.tags is None:
            raise ValueError("Tags cannot be null. Use an empty list to clear tags.")
        if "entry_date" in self.model_fields_set and self.entry_date is None:
            raise ValueError("entry_date cannot be null.")
        return self


class JournalEntryResponse(BaseModel):
    id: str
    title: Optional[str] = None
    content: str
    mood: Optional[MoodValue] = None
    tags: List[str] = Field(default_factory=list)
    entry_date: str
    created_at: str
    updated_at: str
