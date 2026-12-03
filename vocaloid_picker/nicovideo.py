"""ニコニコ動画スナップショット検索 API v2 の非同期クライアントおよび選曲ロジック。"""

from __future__ import annotations

import asyncio
import html
import logging
import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import aiohttp

from vocaloid_picker.config import JST
from vocaloid_picker.storage import JsonStore

logger = logging.getLogger(__name__)

DEFAULT_API_URL = (
    "https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search"
)
DEFAULT_LIMIT = 100
RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_USER_AGENT = "VocaloidPicker/2.0"


@dataclass(frozen=True)
class VideoItem:
    """検索 API から取得した動画情報。"""

    content_id: str
    title: str


@dataclass(frozen=True)
class PickResult:
    """選曲処理の結果。"""

    message: str
    video: VideoItem | None
    is_error: bool
    status_code: int | None


def get_target_date_range(now: datetime | None = None) -> tuple[str, str]:
    """JST 基準で「前日 00:00:00〜当日 00:00:00」の ISO8601 範囲を返す。"""
    if now is None:
        current = datetime.now(JST)
    elif now.tzinfo is None:
        current = now.replace(tzinfo=JST)
    else:
        current = now.astimezone(JST)

    today = current.date()
    yesterday = today - timedelta(days=1)
    start_iso = f"{yesterday.isoformat()}T00:00:00+09:00"
    end_iso = f"{today.isoformat()}T00:00:00+09:00"
    return start_iso, end_iso


def build_search_params(
    search_tag: str,
    now: datetime | None = None,
    limit: int = DEFAULT_LIMIT,
) -> dict[str, str]:
    """ニコニコ動画スナップショット検索 API のクエリパラメータを構築する。"""
    start_iso, end_iso = get_target_date_range(now)
    return {
        "q": search_tag,
        "targets": "tagsExact",
        "fields": "contentId,title",
        "filters[startTime][gte]": start_iso,
        "filters[startTime][lt]": end_iso,
        "_sort": "startTime",
        "_limit": str(limit),
        "_context": "vocaloid_everyday",
    }


def parse_video_items(payload: Mapping[str, Any]) -> list[VideoItem]:
    """API レスポンス JSON から有効な動画アイテム一覧を抽出する。"""
    raw_data = payload.get("data")
    if not isinstance(raw_data, list):
        return []

    items: list[VideoItem] = []
    for entry in raw_data:
        if not isinstance(entry, Mapping):
            continue
        content_id = entry.get("contentId")
        title = entry.get("title")
        if isinstance(content_id, str) and content_id.strip() and isinstance(title, str):
            decoded_title = html.unescape(title).strip()
            if decoded_title:
                items.append(VideoItem(content_id=content_id.strip(), title=decoded_title))
    return items


def select_video(
    items: Sequence[VideoItem],
    history: Sequence[str],
    rng: random.Random | None = None,
) -> VideoItem | None:
    """履歴にない未紹介曲を優先してランダムに1曲選ぶ。全件既出なら全体から選ぶ。"""
    if not items:
        return None

    chooser = rng if rng is not None else random.Random()
    history_set = set(history)
    unseen = [item for item in items if item.content_id not in history_set]
    pool = unseen if unseen else items
    return chooser.choice(pool)


def format_video_message(video: VideoItem) -> str:
    """Discord 送信用の紹介メッセージを組み立てる。"""
    return (
        f"今日の新着ボカロ曲だよ！\n\n"
        f"{video.title}\n"
        f"https://www.nicovideo.jp/watch/{video.content_id}"
    )


def format_error_message(status_code: int | None) -> str:
    """API ステータスコードに応じた日本語エラーメッセージを返す。"""
    if status_code is None:
        return "エラー：通信に失敗しました。"
    if status_code == 400:
        return "エラー：パラメータが不正です。"
    if status_code == 500:
        return "エラー：検索サーバに異常が発生しています。"
    if status_code == 503:
        return "エラー：サービスがメンテナンス中です。"
    return f"エラー： HTTPステータスコード{status_code}"


def _extract_meta_status(payload: Any, fallback_status: int) -> int:
    """レスポンスの meta.status が整数であれば優先して返す。"""
    if isinstance(payload, Mapping):
        meta = payload.get("meta")
        if isinstance(meta, Mapping):
            meta_status = meta.get("status")
            if isinstance(meta_status, int) and not isinstance(meta_status, bool):
                return meta_status
    return fallback_status


async def fetch_yesterday_videos(
    session: aiohttp.ClientSession,
    *,
    search_tag: str,
    url: str = DEFAULT_API_URL,
    timeout_seconds: float = 10.0,
    max_retries: int = 2,
    retry_base_delay: float = 1.0,
    limit: int = DEFAULT_LIMIT,
    now: datetime | None = None,
) -> tuple[int | None, list[VideoItem]]:
    """前日の新着動画を非同期で取得し、(ステータスコード, 動画一覧) を返す。"""
    params = build_search_params(search_tag=search_tag, now=now, limit=limit)
    timeout = aiohttp.ClientTimeout(total=timeout_seconds)
    headers = {"User-Agent": _USER_AGENT}

    for attempt in range(max_retries + 1):
        try:
            async with session.get(
                url,
                params=params,
                headers=headers,
                timeout=timeout,
            ) as response:
                http_status = response.status
                try:
                    payload = await response.json(content_type=None)
                except (ValueError, aiohttp.ContentTypeError) as exc:
                    logger.warning("ニコニコ API の JSON 解析に失敗しました: %s", exc)
                    if http_status in RETRYABLE_STATUS_CODES and attempt < max_retries:
                        delay = retry_base_delay * (2**attempt)
                        await asyncio.sleep(delay)
                        continue
                    return (
                        http_status if http_status != 200 else None,
                        [],
                    )

                effective_status = _extract_meta_status(payload, http_status)
                if effective_status == 200:
                    items = parse_video_items(payload)
                    logger.info("ニコニコ API から %d 件の動画を取得しました。", len(items))
                    return 200, items

                if effective_status in RETRYABLE_STATUS_CODES and attempt < max_retries:
                    delay = retry_base_delay * (2**attempt)
                    logger.warning(
                        "ニコニコ API がリトライ可能ステータス %s を返しました。"
                        "%s 秒後に再試行します (%d/%d)。",
                        effective_status,
                        delay,
                        attempt + 1,
                        max_retries,
                    )
                    await asyncio.sleep(delay)
                    continue

                logger.error("ニコニコ API がエラーステータスを返しました: %s", effective_status)
                return effective_status, []

        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            if attempt < max_retries:
                delay = retry_base_delay * (2**attempt)
                logger.warning(
                    "ニコニコ API 通信エラー (%s)。%s 秒後に再試行します (%d/%d)。",
                    exc,
                    delay,
                    attempt + 1,
                    max_retries,
                )
                await asyncio.sleep(delay)
                continue
            logger.error("ニコニコ API 通信が最大リトライ回数後に失敗しました: %s", exc)
            return None, []

    return None, []


async def pick_song_message(
    session: aiohttp.ClientSession,
    store: JsonStore,
    *,
    search_tag: str,
    url: str = DEFAULT_API_URL,
    timeout_seconds: float = 10.0,
    max_retries: int = 2,
    retry_base_delay: float = 1.0,
    now: datetime | None = None,
    rng: random.Random | None = None,
) -> PickResult:
    """動画一覧を取得し、未紹介曲から1曲選んでメッセージと履歴を更新する。"""
    status_code, items = await fetch_yesterday_videos(
        session,
        search_tag=search_tag,
        url=url,
        timeout_seconds=timeout_seconds,
        max_retries=max_retries,
        retry_base_delay=retry_base_delay,
        now=now,
    )

    if status_code != 200:
        return PickResult(
            message=format_error_message(status_code),
            video=None,
            is_error=True,
            status_code=status_code,
        )

    if not items:
        return PickResult(
            message="昨日は対象のボカロ新曲が見つかりませんでした。",
            video=None,
            is_error=False,
            status_code=200,
        )

    history = store.load_history()
    selected = select_video(items, history, rng=rng)
    if selected is None:
        return PickResult(
            message="昨日は対象のボカロ新曲が見つかりませんでした。",
            video=None,
            is_error=False,
            status_code=200,
        )

    store.add_history(selected.content_id)
    return PickResult(
        message=format_video_message(selected),
        video=selected,
        is_error=False,
        status_code=200,
    )


async def _cli_main() -> None:
    """単体テスト用の簡易 CLI エントリポイント。"""
    from pathlib import Path

    store = JsonStore(Path("data"))
    async with aiohttp.ClientSession() as session:
        result = await pick_song_message(
            session,
            store,
            search_tag="vocaloidオリジナル曲",
        )
        print(result.message)


if __name__ == "__main__":
    asyncio.run(_cli_main())
