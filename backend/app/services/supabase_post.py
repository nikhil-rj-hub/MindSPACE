from typing import Any, Dict, List, Optional, Set

import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError

from app.core.config import ConfigurationError, Settings, get_settings
from app.schemas.post import PostAuthorResponse, PostLikeResponse, PostResponse
from app.services.supabase_auth import REQUEST_TIMEOUT_SECONDS, _parse_json_safely

POSTS_TABLE_PATH = "/rest/v1/posts"
LIKES_TABLE_PATH = "/rest/v1/post_likes"

AUTHOR_EMBED = "author:profiles(id,username,display_name,avatar_url)"
POST_SELECT_BASE = f"id,content,created_at,updated_at,{AUTHOR_EMBED}"
POST_SELECT_WITH_COUNTS = f"{POST_SELECT_BASE},post_likes(count)"


def _unavailable() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Feed service is currently unavailable.",
    )


def _unexpected() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Unexpected response from feed service.",
    )


def _extract_pg_error_code(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    return str(payload.get("code") or "").strip()


def _extract_like_count(row: Dict[str, Any], default: int = 0) -> int:
    raw_likes = row.get("post_likes")
    if raw_likes is None:
        return default
    if not isinstance(raw_likes, list) or len(raw_likes) == 0:
        return default
    first = raw_likes[0]
    if not isinstance(first, dict) or not isinstance(first.get("count"), int):
        raise _unexpected()
    count = first["count"]
    if count < 0:
        raise _unexpected()
    return count


def _build_post(
    row: Any,
    *,
    liked_by_me: bool = False,
    like_count_override: Optional[int] = None,
) -> PostResponse:
    if not isinstance(row, dict):
        raise _unexpected()
    raw_author = row.get("author")
    if not isinstance(raw_author, dict):
        raise _unexpected()
    try:
        author = PostAuthorResponse(
            id=str(raw_author["id"]),
            username=str(raw_author["username"]),
            display_name=str(raw_author["display_name"]),
            avatar_url=raw_author.get("avatar_url"),
        )
        like_count = (
            like_count_override
            if like_count_override is not None
            else _extract_like_count(row)
        )
        updated_at = row.get("updated_at")
        return PostResponse(
            id=str(row["id"]),
            content=row["content"],
            created_at=str(row["created_at"]),
            updated_at=str(updated_at) if updated_at is not None else None,
            author=author,
            like_count=like_count,
            liked_by_me=liked_by_me,
        )
    except (KeyError, TypeError, ValidationError) as exc:
        raise _unexpected() from exc


def _raise_for_common_error(response: httpx.Response) -> None:
    code = response.status_code
    if code < 400:
        return
    if code == status.HTTP_401_UNAUTHORIZED:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired access token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if code == status.HTTP_403_FORBIDDEN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to perform this action.",
        )
    if code >= 500:
        raise _unavailable()


class SupabasePostService:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def _headers(
        self, access_token: str, *, prefer: Optional[str] = None
    ) -> Dict[str, str]:
        headers = {
            "apikey": self._settings.supabase_publishable_key,
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        access_token: str,
        json_body: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, str]] = None,
        prefer: Optional[str] = None,
    ) -> httpx.Response:
        url = f"{self._settings.supabase_url}{path}"
        try:
            async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
                return await client.request(
                    method=method,
                    url=url,
                    headers=self._headers(access_token, prefer=prefer),
                    json=json_body,
                    params=params,
                )
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Feed service is currently unavailable.",
            ) from exc

    async def _get_liked_post_ids(
        self,
        *,
        user_id: str,
        access_token: str,
        post_ids: List[str],
    ) -> Set[str]:
        if not post_ids:
            return set()
        response = await self._request(
            "GET",
            LIKES_TABLE_PATH,
            access_token=access_token,
            params={
                "user_id": f"eq.{user_id}",
                "post_id": f"in.({','.join(post_ids)})",
                "select": "post_id",
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()
        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        liked: Set[str] = set()
        for row in payload:
            if not isinstance(row, dict) or not row.get("post_id"):
                raise _unexpected()
            liked.add(str(row["post_id"]))
        return liked

    async def create_post(
        self,
        *,
        user_id: str,
        access_token: str,
        content: str,
    ) -> PostResponse:
        response = await self._request(
            "POST",
            POSTS_TABLE_PATH,
            access_token=access_token,
            prefer="return=representation",
            json_body={"user_id": user_id, "content": content},
            params={"select": POST_SELECT_BASE},
        )
        _raise_for_common_error(response)
        payload = _parse_json_safely(response)

        if response.status_code in (
            status.HTTP_400_BAD_REQUEST,
            status.HTTP_409_CONFLICT,
        ):
            pg_code = _extract_pg_error_code(payload)
            if pg_code == "23503":
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please complete your profile before creating a post.",
                )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid post data.",
            )

        if response.status_code >= 400:
            raise _unexpected()

        if not isinstance(payload, list) or len(payload) == 0:
            raise _unexpected()

        return _build_post(payload[0], liked_by_me=False, like_count_override=0)

    async def list_posts(
        self,
        *,
        user_id: str,
        access_token: str,
        limit: int,
        offset: int,
    ) -> List[PostResponse]:
        response = await self._request(
            "GET",
            POSTS_TABLE_PATH,
            access_token=access_token,
            params={
                "select": POST_SELECT_WITH_COUNTS,
                "order": "created_at.desc,id.desc",
                "limit": str(limit),
                "offset": str(offset),
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            return []

        post_ids: List[str] = []
        for row in payload:
            if not isinstance(row, dict) or not row.get("id"):
                raise _unexpected()
            post_ids.append(str(row["id"]))

        liked_ids = await self._get_liked_post_ids(
            user_id=user_id,
            access_token=access_token,
            post_ids=post_ids,
        )

        return [
            _build_post(row, liked_by_me=str(row["id"]) in liked_ids)
            for row in payload
        ]

    async def get_post(
        self,
        *,
        user_id: str,
        access_token: str,
        post_id: str,
    ) -> PostResponse:
        response = await self._request(
            "GET",
            POSTS_TABLE_PATH,
            access_token=access_token,
            params={
                "id": f"eq.{post_id}",
                "select": POST_SELECT_WITH_COUNTS,
                "limit": "1",
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Post not found.",
            )

        row = payload[0]
        if not isinstance(row, dict) or not row.get("id"):
            raise _unexpected()

        liked_ids = await self._get_liked_post_ids(
            user_id=user_id,
            access_token=access_token,
            post_ids=[str(row["id"])],
        )
        return _build_post(row, liked_by_me=str(row["id"]) in liked_ids)

    async def update_post(
        self,
        *,
        user_id: str,
        access_token: str,
        post_id: str,
        changes: Dict[str, Any],
    ) -> PostResponse:
        # Filtering by id + user_id alongside RLS (posts_update_own) ensures
        # another user's post returns 0 rows -> 404.
        response = await self._request(
            "PATCH",
            POSTS_TABLE_PATH,
            access_token=access_token,
            prefer="return=representation",
            json_body=changes,
            params={
                "id": f"eq.{post_id}",
                "user_id": f"eq.{user_id}",
                "select": POST_SELECT_WITH_COUNTS,
            },
        )
        _raise_for_common_error(response)
        payload = _parse_json_safely(response)

        if response.status_code in (
            status.HTTP_400_BAD_REQUEST,
            status.HTTP_409_CONFLICT,
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid post data.",
            )
        if response.status_code >= 400:
            raise _unexpected()

        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Post not found.",
            )

        row = payload[0]
        if not isinstance(row, dict) or not row.get("id"):
            raise _unexpected()

        liked_ids = await self._get_liked_post_ids(
            user_id=user_id,
            access_token=access_token,
            post_ids=[str(row["id"])],
        )
        return _build_post(row, liked_by_me=str(row["id"]) in liked_ids)

    async def delete_post(
        self,
        *,
        user_id: str,
        access_token: str,
        post_id: str,
    ) -> None:
        response = await self._request(
            "DELETE",
            POSTS_TABLE_PATH,
            access_token=access_token,
            prefer="return=representation",
            params={
                "id": f"eq.{post_id}",
                "user_id": f"eq.{user_id}",
                "select": "id",
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Post not found.",
            )

    async def like_post(
        self,
        *,
        user_id: str,
        access_token: str,
        post_id: str,
    ) -> PostLikeResponse:
        response = await self._request(
            "POST",
            LIKES_TABLE_PATH,
            access_token=access_token,
            prefer="return=representation",
            json_body={"post_id": post_id, "user_id": user_id},
            params={"select": "id,post_id"},
        )
        _raise_for_common_error(response)
        payload = _parse_json_safely(response)

        if response.status_code == status.HTTP_409_CONFLICT:
            pg_code = _extract_pg_error_code(payload)
            if pg_code == "23503":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Post not found.",
                )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You have already liked this post.",
            )

        if response.status_code == status.HTTP_400_BAD_REQUEST:
            pg_code = _extract_pg_error_code(payload)
            if pg_code == "23505":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="You have already liked this post.",
                )
            if pg_code == "23503":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Post not found.",
                )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unable to like post.",
            )

        if response.status_code >= 400:
            raise _unexpected()

        if not isinstance(payload, list) or len(payload) == 0:
            raise _unexpected()
        first = payload[0]
        if not isinstance(first, dict) or not first.get("post_id"):
            raise _unexpected()

        return PostLikeResponse(post_id=str(first["post_id"]), liked=True)

    async def unlike_post(
        self,
        *,
        user_id: str,
        access_token: str,
        post_id: str,
    ) -> None:
        response = await self._request(
            "DELETE",
            LIKES_TABLE_PATH,
            access_token=access_token,
            prefer="return=representation",
            params={
                "post_id": f"eq.{post_id}",
                "user_id": f"eq.{user_id}",
                "select": "id",
            },
        )
        _raise_for_common_error(response)
        if response.status_code >= 400:
            raise _unexpected()

        payload = _parse_json_safely(response)
        if not isinstance(payload, list):
            raise _unexpected()
        if len(payload) == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Like not found.",
            )


def get_post_service() -> SupabasePostService:
    try:
        settings = get_settings()
    except ConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Feed service is not configured.",
        ) from exc
    return SupabasePostService(settings=settings)
