import json
from typing import Callable, List, Optional

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import supabase_post

TEST_SUPABASE_URL = "https://example.supabase.co"
TEST_PUBLISHABLE_KEY = "sb_publishable_test_key_123"
VERIFIED_USER_ID = "11111111-1111-1111-1111-111111111111"
OTHER_USER_ID = "99999999-9999-9999-9999-999999999999"
TEST_TOKEN = "valid-user-jwt-token"
AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}
POST_ID = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
POST_ID_2 = "ffffffff-ffff-ffff-ffff-ffffffffffff"


@pytest.fixture(autouse=True)
def configure_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", TEST_SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", TEST_PUBLISHABLE_KEY)


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


def _mock_supabase(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> List[httpx.Request]:
    captured: List[httpx.Request] = []

    def _wrapped(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return handler(request)

    transport = httpx.MockTransport(_wrapped)
    real_async_client = httpx.AsyncClient

    def _client_factory(*args, **kwargs):
        kwargs["transport"] = transport
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(supabase_post.httpx, "AsyncClient", _client_factory)
    return captured


def _verified_auth_response() -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "id": VERIFIED_USER_ID,
            "email": "tester@example.com",
            "email_confirmed_at": "2026-12-24T12:00:00Z",
            "user_metadata": {"display_name": "Tester"},
        },
    )


def _author(
    *,
    user_id: str = VERIFIED_USER_ID,
    username: str = "tester",
    display_name: str = "Tester",
    avatar_url: Optional[str] = None,
) -> dict:
    return {
        "id": user_id,
        "username": username,
        "display_name": display_name,
        "avatar_url": avatar_url,
    }


def _post_row(
    *,
    post_id: str = POST_ID,
    content: str = "Synthetic community post.",
    created_at: str = "2026-12-28T10:00:00+00:00",
    updated_at: Optional[str] = None,
    author: Optional[dict] = None,
    like_count: Optional[int] = 0,
) -> dict:
    row = {
        "id": post_id,
        "content": content,
        "created_at": created_at,
        "updated_at": updated_at,
        "author": author or _author(),
    }
    if like_count is not None:
        row["post_likes"] = [{"count": like_count}]
    return row


def _routing_handler(
    *,
    posts_handler: Optional[Callable[[httpx.Request], httpx.Response]] = None,
    likes_handler: Optional[Callable[[httpx.Request], httpx.Response]] = None,
) -> Callable[[httpx.Request], httpx.Response]:
    def _handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/auth/v1/user":
            return _verified_auth_response()
        if req.url.path == "/rest/v1/posts" and posts_handler is not None:
            return posts_handler(req)
        if req.url.path == "/rest/v1/post_likes" and likes_handler is not None:
            return likes_handler(req)
        raise AssertionError(f"Unexpected request: {req.method} {req.url}")

    return _handler


def _assert_user_credentials(req: httpx.Request) -> None:
    assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert req.headers["apikey"] == TEST_PUBLISHABLE_KEY


# --------------------------------------------------------------------------- #
# Create post
# --------------------------------------------------------------------------- #
def test_create_post_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(
                201, json=[_post_row(like_count=None)]
            )
        ),
    )

    res = client.post(
        "/v1/posts",
        headers=AUTH,
        json={"content": "Synthetic community post."},
    )

    assert res.status_code == 201
    assert res.json() == {
        "id": POST_ID,
        "content": "Synthetic community post.",
        "created_at": "2026-12-28T10:00:00+00:00",
        "updated_at": None,
        "author": _author(),
        "like_count": 0,
        "liked_by_me": False,
    }
    assert TEST_TOKEN not in res.text
    assert TEST_PUBLISHABLE_KEY not in res.text

    post_reqs = [r for r in captured if r.url.path == "/rest/v1/posts"]
    assert len(post_reqs) == 1
    req = post_reqs[0]
    assert req.method == "POST"
    _assert_user_credentials(req)
    assert req.headers["prefer"] == "return=representation"
    assert json.loads(req.content) == {
        "user_id": VERIFIED_USER_ID,
        "content": "Synthetic community post.",
    }


def test_create_post_ignores_client_supplied_user_id_and_timestamps(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(
                201, json=[_post_row(like_count=None)]
            )
        ),
    )

    res = client.post(
        "/v1/posts",
        headers=AUTH,
        json={
            "content": "Hello community",
            "user_id": OTHER_USER_ID,
            "id": POST_ID_2,
            "created_at": "2020-01-01T00:00:00Z",
        },
    )

    assert res.status_code == 201
    post_req = [r for r in captured if r.url.path == "/rest/v1/posts"][0]
    assert json.loads(post_req.content) == {
        "user_id": VERIFIED_USER_ID,
        "content": "Hello community",
    }


def test_create_post_missing_profile_fk_returns_400(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(
                409,
                json={
                    "code": "23503",
                    "message": 'insert or update on table "posts" violates foreign key constraint "posts_user_id_fkey"',
                },
            )
        ),
    )

    res = client.post("/v1/posts", headers=AUTH, json={"content": "Hello"})
    assert res.status_code == 400
    assert res.json() == {
        "detail": "Please complete your profile before creating a post."
    }
    assert "23503" not in res.text and "posts_user_id_fkey" not in res.text


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"content": ""},
        {"content": "   \n\t  "},
        {"content": "x" * 5001},
        {"content": None},
    ],
)
def test_create_post_invalid_content_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, body: dict
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.post("/v1/posts", headers=AUTH, json=body)
    assert res.status_code == 422
    assert [r for r in captured if r.url.path == "/rest/v1/posts"] == []


# --------------------------------------------------------------------------- #
# List posts (feed pagination, ordering, like counts, liked_by_me, no N+1)
# --------------------------------------------------------------------------- #
def test_list_posts_batched_likes_no_n_plus_1(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = [
        _post_row(
            post_id=POST_ID,
            content="Post 1",
            created_at="2026-12-28T11:00:00+00:00",
            like_count=3,
        ),
        _post_row(
            post_id=POST_ID_2,
            content="Post 2",
            created_at="2026-12-28T10:00:00+00:00",
            author=_author(user_id=OTHER_USER_ID, username="other", display_name="Other"),
            like_count=0,
        ),
    ]
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(200, json=rows),
            likes_handler=lambda req: httpx.Response(
                200, json=[{"post_id": POST_ID}]
            ),
        ),
    )

    res = client.get("/v1/posts?limit=10&offset=5", headers=AUTH)

    assert res.status_code == 200
    data = res.json()
    assert len(data) == 2
    assert data[0]["id"] == POST_ID
    assert data[0]["like_count"] == 3
    assert data[0]["liked_by_me"] is True
    assert data[1]["id"] == POST_ID_2
    assert data[1]["like_count"] == 0
    assert data[1]["liked_by_me"] is False
    assert data[1]["author"]["username"] == "other"

    # Exactly 1 posts query + 1 batched likes query (no N+1)
    post_reqs = [r for r in captured if r.url.path == "/rest/v1/posts"]
    like_reqs = [r for r in captured if r.url.path == "/rest/v1/post_likes"]
    assert len(post_reqs) == 1
    assert len(like_reqs) == 1

    post_params = post_reqs[0].url.params
    assert post_params["order"] == "created_at.desc,id.desc"
    assert post_params["limit"] == "10"
    assert post_params["offset"] == "5"
    _assert_user_credentials(post_reqs[0])

    like_params = like_reqs[0].url.params
    assert like_params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert like_params["post_id"] == f"in.({POST_ID},{POST_ID_2})"
    _assert_user_credentials(like_reqs[0])


def test_list_posts_empty_feed_skips_likes_query(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(posts_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.get("/v1/posts", headers=AUTH)
    assert res.status_code == 200
    assert res.json() == []
    assert [r for r in captured if r.url.path == "/rest/v1/post_likes"] == []


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "offset=-1", "limit=abc"])
def test_list_posts_invalid_pagination_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, query: str
) -> None:
    _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.get(f"/v1/posts?{query}", headers=AUTH)
    assert res.status_code == 422


# --------------------------------------------------------------------------- #
# Get single post
# --------------------------------------------------------------------------- #
def test_get_post_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(
                200, json=[_post_row(like_count=7)]
            ),
            likes_handler=lambda req: httpx.Response(
                200, json=[{"post_id": POST_ID}]
            ),
        ),
    )

    res = client.get(f"/v1/posts/{POST_ID}", headers=AUTH)
    assert res.status_code == 200
    body = res.json()
    assert body["id"] == POST_ID
    assert body["like_count"] == 7
    assert body["liked_by_me"] is True


def test_get_post_not_found(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(posts_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.get(f"/v1/posts/{POST_ID}", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Post not found."}


# --------------------------------------------------------------------------- #
# Update post (PATCH)
# --------------------------------------------------------------------------- #
def test_update_post_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    updated = _post_row(
        content="Edited content",
        updated_at="2026-12-28T12:00:00+00:00",
        like_count=2,
    )
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(200, json=[updated]),
            likes_handler=lambda req: httpx.Response(200, json=[]),
        ),
    )

    res = client.patch(
        f"/v1/posts/{POST_ID}",
        headers=AUTH,
        json={
            "content": "Edited content",
            "user_id": OTHER_USER_ID,
            "id": POST_ID_2,
            "updated_at": "2020-01-01T00:00:00Z",
        },
    )

    assert res.status_code == 200
    body = res.json()
    assert body["content"] == "Edited content"
    assert body["updated_at"] == "2026-12-28T12:00:00+00:00"
    assert body["like_count"] == 2
    assert body["liked_by_me"] is False

    post_req = [r for r in captured if r.url.path == "/rest/v1/posts"][0]
    assert post_req.method == "PATCH"
    assert post_req.url.params["id"] == f"eq.{POST_ID}"
    assert post_req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert json.loads(post_req.content) == {"content": "Edited content"}


def test_update_other_users_post_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(posts_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.patch(
        f"/v1/posts/{POST_ID_2}",
        headers=AUTH,
        json={"content": "Attempted edit", "user_id": OTHER_USER_ID},
    )

    assert res.status_code == 404
    post_req = [r for r in captured if r.url.path == "/rest/v1/posts"][0]
    assert post_req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"
    assert "user_id" not in json.loads(post_req.content)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"user_id": OTHER_USER_ID},
        {"content": None},
        {"content": "   "},
        {"content": "x" * 5001},
    ],
)
def test_update_post_invalid_payloads_rejected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, body: dict
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = client.patch(f"/v1/posts/{POST_ID}", headers=AUTH, json=body)
    assert res.status_code == 422
    assert [r for r in captured if r.url.path == "/rest/v1/posts"] == []


# --------------------------------------------------------------------------- #
# Delete post
# --------------------------------------------------------------------------- #
def test_delete_post_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(200, json=[{"id": POST_ID}])
        ),
    )

    res = client.delete(f"/v1/posts/{POST_ID}", headers=AUTH)
    assert res.status_code == 204
    assert res.content == b""

    post_req = [r for r in captured if r.url.path == "/rest/v1/posts"][0]
    assert post_req.method == "DELETE"
    assert post_req.url.params["id"] == f"eq.{POST_ID}"
    assert post_req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


def test_delete_other_users_post_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(posts_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.delete(f"/v1/posts/{POST_ID_2}", headers=AUTH)
    assert res.status_code == 404
    post_req = [r for r in captured if r.url.path == "/rest/v1/posts"][0]
    assert post_req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


# --------------------------------------------------------------------------- #
# Likes (like & unlike)
# --------------------------------------------------------------------------- #
def test_like_post_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            likes_handler=lambda req: httpx.Response(
                201,
                json=[{"id": "12345678-1234-1234-1234-123456789012", "post_id": POST_ID}],
            )
        ),
    )

    res = client.post(f"/v1/posts/{POST_ID}/like", headers=AUTH)
    assert res.status_code == 201
    assert res.json() == {"post_id": POST_ID, "liked": True}

    like_req = [r for r in captured if r.url.path == "/rest/v1/post_likes"][0]
    assert like_req.method == "POST"
    _assert_user_credentials(like_req)
    assert like_req.headers["prefer"] == "return=representation"
    assert json.loads(like_req.content) == {
        "post_id": POST_ID,
        "user_id": VERIFIED_USER_ID,
    }


def test_like_post_duplicate_returns_409(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            likes_handler=lambda req: httpx.Response(
                409,
                json={
                    "code": "23505",
                    "message": 'duplicate key value violates unique constraint "post_likes_unique_user_post"',
                },
            )
        ),
    )

    res = client.post(f"/v1/posts/{POST_ID}/like", headers=AUTH)
    assert res.status_code == 409
    assert res.json() == {"detail": "You have already liked this post."}
    assert "23505" not in res.text and "post_likes_unique_user_post" not in res.text


def test_like_missing_post_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            likes_handler=lambda req: httpx.Response(
                409,
                json={
                    "code": "23503",
                    "message": 'insert or update on table "post_likes" violates foreign key constraint "post_likes_post_id_fkey"',
                },
            )
        ),
    )

    res = client.post(f"/v1/posts/{POST_ID}/like", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Post not found."}
    assert "23503" not in res.text


def test_unlike_post_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        _routing_handler(
            likes_handler=lambda req: httpx.Response(
                200, json=[{"id": "12345678-1234-1234-1234-123456789012"}]
            )
        ),
    )

    res = client.delete(f"/v1/posts/{POST_ID}/like", headers=AUTH)
    assert res.status_code == 204
    assert res.content == b""

    like_req = [r for r in captured if r.url.path == "/rest/v1/post_likes"][0]
    assert like_req.method == "DELETE"
    _assert_user_credentials(like_req)
    assert like_req.url.params["post_id"] == f"eq.{POST_ID}"
    assert like_req.url.params["user_id"] == f"eq.{VERIFIED_USER_ID}"


def test_unlike_post_repeated_or_missing_returns_404(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(likes_handler=lambda req: httpx.Response(200, json=[])),
    )

    res = client.delete(f"/v1/posts/{POST_ID}/like", headers=AUTH)
    assert res.status_code == 404
    assert res.json() == {"detail": "Like not found."}


# --------------------------------------------------------------------------- #
# Authentication & invalid UUIDs
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("post", "/v1/posts", {"json": {"content": "Hi"}}),
        ("get", "/v1/posts", {}),
        ("get", f"/v1/posts/{POST_ID}", {}),
        ("patch", f"/v1/posts/{POST_ID}", {"json": {"content": "Hi"}}),
        ("delete", f"/v1/posts/{POST_ID}", {}),
        ("post", f"/v1/posts/{POST_ID}/like", {}),
        ("delete", f"/v1/posts/{POST_ID}/like", {}),
    ],
)
def test_missing_authentication_returns_401(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    kwargs: dict,
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = getattr(client, method)(path, **kwargs)
    assert res.status_code == 401
    assert captured == []


@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("post", "/v1/posts", {"json": {"content": "Hi"}}),
        ("get", "/v1/posts", {}),
        ("get", f"/v1/posts/{POST_ID}", {}),
        ("patch", f"/v1/posts/{POST_ID}", {"json": {"content": "Hi"}}),
        ("delete", f"/v1/posts/{POST_ID}", {}),
        ("post", f"/v1/posts/{POST_ID}/like", {}),
        ("delete", f"/v1/posts/{POST_ID}/like", {}),
    ],
)
def test_invalid_authentication_returns_401_without_db_call(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    kwargs: dict,
) -> None:
    captured = _mock_supabase(
        monkeypatch,
        lambda req: httpx.Response(401, json={"error_code": "bad_jwt"}),
    )
    res = getattr(client, method)(
        path, headers={"Authorization": "Bearer expired-token"}, **kwargs
    )
    assert res.status_code == 401
    assert [r for r in captured if r.url.path.startswith("/rest/v1/")] == []


@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("get", "/v1/posts/not-a-uuid", {}),
        ("patch", "/v1/posts/not-a-uuid", {"json": {"content": "Hi"}}),
        ("delete", "/v1/posts/not-a-uuid", {}),
        ("post", "/v1/posts/not-a-uuid/like", {}),
        ("delete", "/v1/posts/not-a-uuid/like", {}),
    ],
)
def test_invalid_uuid_path_rejected(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    kwargs: dict,
) -> None:
    captured = _mock_supabase(monkeypatch, lambda req: _verified_auth_response())
    res = getattr(client, method)(path, headers=AUTH, **kwargs)
    assert res.status_code == 422
    assert [r for r in captured if r.url.path.startswith("/rest/v1/")] == []


# --------------------------------------------------------------------------- #
# Malformed responses, upstream errors, timeouts & config
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "bad_payload",
    [
        {"not": "a list"},
        [{"id": POST_ID, "content": "missing author", "created_at": "2026-12-28T10:00:00Z"}],
        [
            {
                **_post_row(),
                "post_likes": [{"count": "not-an-int"}],
            }
        ],
    ],
)
def test_list_posts_malformed_payload_returns_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, bad_payload
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(200, json=bad_payload),
            likes_handler=lambda req: httpx.Response(200, json=[]),
        ),
    )
    res = client.get("/v1/posts", headers=AUTH)
    assert res.status_code == 502
    assert res.json() == {"detail": "Unexpected response from feed service."}


def test_post_rls_403_returns_safe_403(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(
                403,
                json={"code": "42501", "message": "violates row-level security"},
            )
        ),
    )
    res = client.post("/v1/posts", headers=AUTH, json={"content": "Hi"})
    assert res.status_code == 403
    assert "42501" not in res.text and "row-level" not in res.text


def test_supabase_500_returns_safe_502(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_supabase(
        monkeypatch,
        _routing_handler(
            posts_handler=lambda req: httpx.Response(500, text="Internal Postgres crash")
        ),
    )
    res = client.get("/v1/posts", headers=AUTH)
    assert res.status_code == 502
    assert res.json() == {"detail": "Feed service is currently unavailable."}
    assert "Postgres" not in res.text


@pytest.mark.parametrize(
    "exc",
    [
        httpx.ConnectTimeout("timed out"),
        httpx.ReadTimeout("timed out"),
        httpx.ConnectError("connection refused"),
    ],
)
def test_supabase_timeout_or_network_error_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, exc: Exception
) -> None:
    def _fail(req: httpx.Request) -> httpx.Response:
        raise exc

    _mock_supabase(monkeypatch, _routing_handler(posts_handler=_fail))
    res = client.get("/v1/posts", headers=AUTH)
    assert res.status_code == 503
    assert res.json() == {"detail": "Feed service is currently unavailable."}
    assert TEST_TOKEN not in res.text and TEST_PUBLISHABLE_KEY not in res.text


def test_feed_missing_env_returns_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    res = client.get("/v1/posts", headers=AUTH)
    assert res.status_code == 503
