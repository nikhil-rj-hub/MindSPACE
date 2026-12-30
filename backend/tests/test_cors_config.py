import pytest
from fastapi.testclient import TestClient

from app.core.config import (
    DEFAULT_CORS_ALLOWED_ORIGINS,
    ConfigurationError,
    get_cors_allowed_origins,
    get_settings,
    parse_cors_allowed_origins,
)
from app.main import create_app


def test_default_localhost_origins_when_unset_or_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("CORS_ALLOWED_ORIGINS", raising=False)
    assert get_cors_allowed_origins() == [
        "http://localhost:5500",
        "http://127.0.0.1:5500",
    ]
    assert parse_cors_allowed_origins(None) == DEFAULT_CORS_ALLOWED_ORIGINS
    assert parse_cors_allowed_origins("   ") == DEFAULT_CORS_ALLOWED_ORIGINS


def test_single_and_multiple_custom_origins_with_whitespace_handling(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "https://mindspace.example.com")
    assert get_cors_allowed_origins() == ["https://mindspace.example.com"]

    monkeypatch.setenv(
        "CORS_ALLOWED_ORIGINS",
        "  https://mindspace.example.com/ , https://staging.mindspace.example.com , https://mindspace.example.com  ",
    )
    assert get_cors_allowed_origins() == [
        "https://mindspace.example.com",
        "https://staging.mindspace.example.com",
    ]

    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test_key")
    settings = get_settings()
    assert settings.cors_allowed_origins == (
        "https://mindspace.example.com",
        "https://staging.mindspace.example.com",
    )


@pytest.mark.parametrize(
    "bad_value",
    [
        "*",
        "https://mindspace.example.com,*",
        "https://mindspace.example.com, ,https://other.example.com",
        ",",
        "ftp://mindspace.example.com",
        "mindspace.example.com",
        "https://mindspace.example.com/path",
        "https://mindspace.example.com?query=1",
        "https://user:pass@mindspace.example.com",
    ],
)
def test_invalid_cors_origins_raise_configuration_error(bad_value: str) -> None:
    with pytest.raises(ConfigurationError):
        parse_cors_allowed_origins(bad_value)


def test_cors_preflight_allows_configured_origin_and_rejects_disallowed_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(
        "CORS_ALLOWED_ORIGINS",
        "https://app.mindspace.example.com,https://preview.mindspace.example.com",
    )
    client = TestClient(create_app())

    # Allowed origin preflight
    allowed_resp = client.options(
        "/health",
        headers={
            "Origin": "https://app.mindspace.example.com",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Authorization,Content-Type",
        },
    )
    assert allowed_resp.status_code == 200
    assert (
        allowed_resp.headers.get("access-control-allow-origin")
        == "https://app.mindspace.example.com"
    )
    assert allowed_resp.headers.get("access-control-allow-credentials") == "true"

    # Disallowed origin preflight
    disallowed_resp = client.options(
        "/health",
        headers={
            "Origin": "https://evil.example.com",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert disallowed_resp.headers.get("access-control-allow-origin") is None
