import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[2]
load_dotenv(dotenv_path=BACKEND_DIR / ".env", override=False)


class ConfigurationError(RuntimeError):
    """Raised when required backend environment configuration is missing."""


@dataclass(frozen=True)
class Settings:
    supabase_url: str
    supabase_publishable_key: str

    def __repr__(self) -> str:
        return f"Settings(supabase_url={self.supabase_url!r}, supabase_publishable_key='***')"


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

    return Settings(
        supabase_url=supabase_url,
        supabase_publishable_key=supabase_publishable_key,
    )
