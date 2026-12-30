from typing import List, Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import get_cors_allowed_origins
from app.routers.ai import router as ai_router
from app.routers.auth import router as auth_router
from app.routers.journal import router as journal_router
from app.routers.mood import router as mood_router
from app.routers.post import router as post_router
from app.routers.profile import router as profile_router
from app.routers.session import router as session_router

APP_NAME = "MindSpace"
APP_VERSION = "1.0.0"

ALLOWED_ORIGINS = get_cors_allowed_origins()


def create_app(allowed_origins: Optional[List[str]] = None) -> FastAPI:
    origins = (
        list(allowed_origins)
        if allowed_origins is not None
        else get_cors_allowed_origins()
    )

    application = FastAPI(
        title="MindSpace API",
        description="Backend API for the MindSpace wellbeing application",
        version=APP_VERSION,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Accept"],
    )

    application.include_router(auth_router)
    application.include_router(profile_router)
    application.include_router(mood_router)
    application.include_router(journal_router)
    application.include_router(post_router)
    application.include_router(session_router)
    application.include_router(ai_router)

    @application.get("/")
    def root():
        return {"message": "Welcome to the MindSpace API", "status": "running"}

    @application.get("/health")
    def health():
        return {"status": "healthy", "application": APP_NAME, "version": APP_VERSION}

    return application


app = create_app(allowed_origins=ALLOWED_ORIGINS)
