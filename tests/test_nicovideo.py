"""vocaloid_picker.nicovideo の単体テスト。"""

from __future__ import annotations

import asyncio
import random
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiohttp

from vocaloid_picker.nicovideo import (
    DEFAULT_LIMIT,
    VideoItem,
    build_search_params,
    fetch_yesterday_videos,
    format_error_message,
    get_target_date_range,
    parse_video_items,
    pick_song_message,
    select_video,
)
from vocaloid_picker.storage import JsonStore


class _FakeResponse:
    """aiohttp レスポンスのモック。"""

    def __init__(self, status: int, payload: Any) -> None:
        self.status = status
        self._payload = payload

    async def __aenter__(self) -> _FakeResponse:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    async def json(self, content_type: Any = None) -> Any:
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


class _FakeSession:
    """aiohttp.ClientSession のモック。"""

    def __init__(self, outcomes: list[Any]) -> None:
        self._outcomes = list(outcomes)
        self.calls: list[dict[str, Any]] = []

    def get(self, url: str, **kwargs: Any) -> _FakeResponse:
        self.calls.append({"url": url, **kwargs})
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def test_get_target_date_range_jst_boundary() -> None:
    """UTC 16:00（JST 翌日 01:00）でも JST 基準で前日範囲になることを確認する。"""
    utc_time = datetime(2026, 5, 1, 16, 0, tzinfo=timezone.utc)
    start_iso, end_iso = get_target_date_range(utc_time)
    assert start_iso == "2026-05-01T00:00:00+09:00"
    assert end_iso == "2026-05-02T00:00:00+09:00"


def test_build_search_params_includes_limit_100() -> None:
    """クエリパラメータに _limit=100 が含まれることを確認する。"""
    params = build_search_params("vocaloidオリジナル曲")
    assert params["q"] == "vocaloidオリジナル曲"
    assert params["targets"] == "tagsExact"
    assert params["_limit"] == str(DEFAULT_LIMIT)
    assert params["_limit"] == "100"


def test_select_video_avoids_history_and_falls_back() -> None:
    """未紹介曲を優先し、全件既出時は全体から選ぶことを確認する。"""
    items = [
        VideoItem(content_id="sm1", title="曲1"),
        VideoItem(content_id="sm2", title="曲2"),
    ]
    rng = random.Random(42)

    picked = select_video(items, history=["sm1"], rng=rng)
    assert picked == VideoItem(content_id="sm2", title="曲2")

    fallback = select_video(items, history=["sm1", "sm2"], rng=rng)
    assert fallback in items

    assert select_video([], history=[]) is None


def test_pick_song_message_success_and_history_update(tmp_path: Path) -> None:
    """HTTP 200 でメッセージ生成・履歴更新が行われることを確認する。"""
    store = JsonStore(tmp_path)
    store.add_history("sm10")

    payload = {
        "meta": {"status": 200},
        "data": [
            {"contentId": "sm10", "title": "既出曲"},
            {"contentId": "sm20", "title": "新着ボカロ曲"},
        ],
    }
    session = _FakeSession([_FakeResponse(200, payload)])

    result = asyncio.run(
        pick_song_message(
            session,  # type: ignore[arg-type]
            store,
            search_tag="vocaloidオリジナル曲",
            rng=random.Random(0),
        )
    )

    assert result.is_error is False
    assert result.status_code == 200
    assert result.video == VideoItem(content_id="sm20", title="新着ボカロ曲")
    assert (
        result.message
        == "今日の新着ボカロ曲だよ！\n\n新着ボカロ曲\nhttps://www.nicovideo.jp/watch/sm20"
    )
    assert store.load_history() == ["sm10", "sm20"]


def test_pick_song_message_empty_data(tmp_path: Path) -> None:
    """検索結果が 0 件のときに IndexError にならず案内メッセージが返ることを確認する。"""
    store = JsonStore(tmp_path)
    session = _FakeSession([_FakeResponse(200, {"meta": {"status": 200}, "data": []})])

    result = asyncio.run(
        pick_song_message(
            session,  # type: ignore[arg-type]
            store,
            search_tag="vocaloidオリジナル曲",
        )
    )

    assert result.is_error is False
    assert result.video is None
    assert result.status_code == 200
    assert "見つかりませんでした" in result.message


def test_fetch_retries_on_503_and_network_error_then_succeeds() -> None:
    """503 や通信例外からリトライして成功できることを確認する。"""
    session = _FakeSession(
        [
            _FakeResponse(503, {"meta": {"status": 503}}),
            aiohttp.ClientConnectionError("temporary error"),
            _FakeResponse(
                200,
                {
                    "meta": {"status": 200},
                    "data": [{"contentId": "sm99", "title": "回復曲"}],
                },
            ),
        ]
    )

    status, items = asyncio.run(
        fetch_yesterday_videos(
            session,  # type: ignore[arg-type]
            search_tag="vocaloidオリジナル曲",
            max_retries=2,
            retry_base_delay=0.0,
        )
    )

    assert status == 200
    assert items == [VideoItem(content_id="sm99", title="回復曲")]
    assert len(session.calls) == 3


def test_fetch_exhausts_retries_and_formats_error(tmp_path: Path) -> None:
    """リトライ上限超過時に通信エラーとして扱われることを確認する。"""
    store = JsonStore(tmp_path)
    session = _FakeSession(
        [
            asyncio.TimeoutError(),
            asyncio.TimeoutError(),
        ]
    )

    result = asyncio.run(
        pick_song_message(
            session,  # type: ignore[arg-type]
            store,
            search_tag="vocaloidオリジナル曲",
            max_retries=1,
            retry_base_delay=0.0,
        )
    )

    assert result.is_error is True
    assert result.status_code is None
    assert result.message == "エラー：通信に失敗しました。"


def test_format_error_message_variants() -> None:
    """各 HTTP ステータスコードに対するエラー文言を確認する。"""
    assert format_error_message(None) == "エラー：通信に失敗しました。"
    assert format_error_message(400) == "エラー：パラメータが不正です。"
    assert format_error_message(500) == "エラー：検索サーバに異常が発生しています。"
    assert format_error_message(503) == "エラー：サービスがメンテナンス中です。"
    assert format_error_message(404) == "エラー： HTTPステータスコード404"


def test_parse_video_items_unescapes_html_entities() -> None:
    """タイトル内の HTML エンティティがデコードされることを確認する。"""
    payload = {
        "data": [
            {
                "contentId": "ss47115779",
                "title": "Weary / 花隈千冬 &amp; 初音ミク &quot;Test&quot; &#39;ok&#39;",
            }
        ]
    }
    items = parse_video_items(payload)
    assert items == [
        VideoItem(
            content_id="ss47115779",
            title="Weary / 花隈千冬 & 初音ミク \"Test\" 'ok'",
        )
    ]
