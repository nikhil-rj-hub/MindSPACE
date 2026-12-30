import pytest
from fastapi.testclient import TestClient

from app.core.config import ConfigurationError, get_enable_api_docs, parse_enable_api_docs
from app.main import create_app


def test_parse_enable_api_docs_defaults_true():
    assert parse_enable_api_docs(None) is True
    assert parse_enable_api_docs("") is True
    assert parse_enable_api_docs("   ") is True


@pytest.mark.parametrize("raw", ["true", "TRUE", "1", "yes", "on"])
def test_parse_enable_api_docs_truthy(raw):
    assert parse_enable_api_docs(raw) is True


@pytest.mark.parametrize("raw", ["false", "FALSE", "0", "no", "off"])
def test_parse_enable_api_docs_falsy(raw):
    assert parse_enable_api_docs(raw) is False


def test_parse_enable_api_docs_rejects_invalid():
    with pytest.raises(ConfigurationError):
        parse_enable_api_docs("maybe")


def test_create_app_enables_docs_by_default(monkeypatch):
    monkeypatch.delenv("ENABLE_API_DOCS", raising=False)
    assert get_enable_api_docs() is True
    client = TestClient(create_app())
    assert client.get("/health").status_code == 200
    assert client.get("/").status_code == 200
    assert client.get("/docs").status_code == 200
    assert client.get("/redoc").status_code == 200
    assert client.get("/openapi.json").status_code == 200


def test_create_app_disables_docs_when_false(monkeypatch):
    monkeypatch.setenv("ENABLE_API_DOCS", "false")
    assert get_enable_api_docs() is False
    client = TestClient(create_app())
    assert client.get("/health").status_code == 200
    assert client.get("/").status_code == 200
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404
    assert client.get("/openapi.json").status_code == 404
