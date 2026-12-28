from typing import Optional

from pydantic import BaseModel, ConfigDict, field_validator, model_validator

MAX_POST_CONTENT_LENGTH = 5000


def _validate_post_content(value: str) -> str:
    if not value.strip():
        raise ValueError("Post content cannot be blank.")
    if len(value) > MAX_POST_CONTENT_LENGTH:
        raise ValueError(
            f"Post content must be at most {MAX_POST_CONTENT_LENGTH} characters."
        )
    return value


class PostCreateRequest(BaseModel):
    # Unknown fields (including any client-supplied user_id, id, created_at) are ignored.
    model_config = ConfigDict(extra="ignore")

    content: str

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: str) -> str:
        return _validate_post_content(value)


class PostUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    content: Optional[str] = None

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return _validate_post_content(value)

    @model_validator(mode="after")
    def validate_update(self) -> "PostUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one editable field (content) must be provided.")
        if "content" in self.model_fields_set and self.content is None:
            raise ValueError("Post content cannot be null.")
        return self


class PostAuthorResponse(BaseModel):
    id: str
    username: str
    display_name: str
    avatar_url: Optional[str] = None


class PostResponse(BaseModel):
    id: str
    content: str
    created_at: str
    updated_at: Optional[str] = None
    author: PostAuthorResponse
    like_count: int = 0
    liked_by_me: bool = False


class PostLikeResponse(BaseModel):
    post_id: str
    liked: bool = True
