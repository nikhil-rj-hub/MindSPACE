import re
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

_USERNAME_REGEX = re.compile(r"^[A-Za-z0-9_.]{3,30}$")


class ProfileCreateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    username: str = Field(..., description="Unique username (3-30 chars: letters, digits, _ or .)")
    display_name: str = Field(..., description="Public display name (1-100 chars)")

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        cleaned = value.strip()
        if not _USERNAME_REGEX.match(cleaned):
            raise ValueError(
                "Username must be 3-30 characters and contain only letters, numbers, underscores, or periods."
            )
        return cleaned

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Display name cannot be blank.")
        if len(cleaned) > 100:
            raise ValueError("Display name must be at most 100 characters.")
        return cleaned


class ProfileResponse(BaseModel):
    id: str
    username: str
    display_name: str
    avatar_url: Optional[str] = None
    bio: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
