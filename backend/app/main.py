from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routers.ai import router as ai_router
from app.routers.auth import router as auth_router
from app.routers.journal import router as journal_router
from app.routers.mood import router as mood_router
from app.routers.post import router as post_router
from app.routers.profile import router as profile_router
from app.routers.session import router as session_router

APP_NAME = "MindSpace"
APP_VERSION = "1.0.0"

app = FastAPI(
    title="MindSpace API",
    description="Backend API for the MindSpace wellbeing application",
    version=APP_VERSION,
)

ALLOWED_ORIGINS = [
    "http://localhost:5500",
    "http://127.0.0.1:5500",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
)

app.include_router(auth_router)
app.include_router(profile_router)
app.include_router(mood_router)
app.include_router(journal_router)
app.include_router(post_router)
app.include_router(session_router)
app.include_router(ai_router)


@app.get("/")
def root():
    return {"message": "Welcome to the MindSpace API", "status": "running"}


@app.get("/health")
def health():
    return {"status": "healthy", "application": APP_NAME, "version": APP_VERSION}
