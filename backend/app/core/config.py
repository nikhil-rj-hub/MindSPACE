import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[2]
load_dotenv(dotenv_path=BACKEND_DIR / ".env", override=False)

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_AI_TIMEOUT_SECONDS = 10.0
MIN_AI_TIMEOUT_SECONDS = 1.0
MAX_AI_TIMEOUT_SECONDS = 30.0
DEFAULT_AI_RATE_LIMIT_PER_MINUTE = 10
MIN_AI_RATE_LIMIT_PER_MINUTE = 1
MAX_AI_RATE_LIMIT_PER_MINUTE = 120
_MODEL_NAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,100}$")


class ConfigurationError(RuntimeError):
    """Raised when required backend environment configuration is missing."""


@dataclass(frozen=True)
class Settings:
    supabase_url: str
    supabase_publishable_key: str
    gemini_api_key: Optional[str] = None
    gemini_model: str = DEFAULT_GEMINI_MODEL
    ai_timeout_seconds: float = DEFAULT_AI_TIMEOUT_SECONDS
    ai_rate_limit_per_minute: int = DEFAULT_AI_RATE_LIMIT_PER_MINUTE

    def __repr__(self) -> str:
        gemini_mask = "'***'" if self.gemini_api_key else "None"
        return (
            f"Settings(supabase_url={self.supabase_url!r}, "
            f"supabase_publishable_key='***', "
            f"gemini_api_key={gemini_mask}, "
            f"gemini_model={self.gemini_model!r}, "
            f"ai_timeout_seconds={self.ai_timeout_seconds!r}, "
            f"ai_rate_limit_per_minute={self.ai_rate_limit_per_minute!r})"
        )


def _parse_ai_timeout(raw: str) -> float:
    if not raw:
        return DEFAULT_AI_TIMEOUT_SECONDS
    try:
        value = float(raw)
    except ValueError as exc:
        raise ConfigurationError("AI_TIMEOUT_SECONDS must be a valid number.") from exc
    if not (MIN_AI_TIMEOUT_SECONDS <= value <= MAX_AI_TIMEOUT_SECONDS):
        raise ConfigurationError(
            f"AI_TIMEOUT_SECONDS must be between {MIN_AI_TIMEOUT_SECONDS} and {MAX_AI_TIMEOUT_SECONDS}."
        )
    return value


def _parse_ai_rate_limit(raw: str) -> int:
    if not raw:
        return DEFAULT_AI_RATE_LIMIT_PER_MINUTE
    try:
        value = int(raw)
    except ValueError as exc:
        raise ConfigurationError(
            "AI_RATE_LIMIT_PER_MINUTE must be a valid integer."
        ) from exc
    if not (MIN_AI_RATE_LIMIT_PER_MINUTE <= value <= MAX_AI_RATE_LIMIT_PER_MINUTE):
        raise ConfigurationError(
            f"AI_RATE_LIMIT_PER_MINUTE must be between {MIN_AI_RATE_LIMIT_PER_MINUTE} "
            f"and {MAX_AI_RATE_LIMIT_PER_MINUTE}."
        )
    return value


def get_settings() -> Settings:
    supabase_url: Optional[str] = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    supabase_publishable_key: Optional[str] = os.getenv(
        "SUPABASE_PUBLISHABLE_KEY", ""
    ).strip()

    missing = []
    if not supabase_url:
        missing.append("SUPABASE_URL")
    if not supabase_publishable_key:
        missing.append("SUPABASE_PUBLISHABLE_KEY")

    if missing:
        raise ConfigurationError(
            f"Missing required environment variable(s): {', '.join(missing)}"
        )

    if not supabase_url.startswith(("https://", "http://")):
        raise ConfigurationError("SUPABASE_URL must start with https:// or http://")

    raw_gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    gemini_api_key: Optional[str] = raw_gemini_key if raw_gemini_key else None

    raw_gemini_model = os.getenv("GEMINI_MODEL", "").strip()
    gemini_model = raw_gemini_model if raw_gemini_model else DEFAULT_GEMINI_MODEL
    if not _MODEL_NAME_PATTERN.match(gemini_model):
        raise ConfigurationError("GEMINI_MODEL contains invalid characters.")

    ai_timeout_seconds = _parse_ai_timeout(os.getenv("AI_TIMEOUT_SECONDS", "").strip())
    ai_rate_limit_per_minute = _parse_ai_rate_limit(
        os.getenv("AI_RATE_LIMIT_PER_MINUTE", "").strip()
    )

    return Settings(
        supabase_url=supabase_url,
        supabase_publishable_key=supabase_publishable_key,
        gemini_api_key=gemini_api_key,
        gemini_model=gemini_model,
        ai_timeout_seconds=ai_timeout_seconds,
        ai_rate_limit_per_minute=ai_rate_limit_per_minute,
    )
