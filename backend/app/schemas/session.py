from typing import Optional

from pydantic import BaseModel


class SessionResponse(BaseModel):
    id: str
    title: str
    description: str
    category: str
    starts_at: str
    ends_at: str
    organizer_name: str
    location: Optional[str] = None
    image_url: Optional[str] = None
    capacity: Optional[int] = None
    created_at: str
    registered_by_me: bool = False


class SessionRegistrationResponse(BaseModel):
    id: str
    session_id: str
    registered_at: str
