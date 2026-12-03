"""vocaloid_picker.bot の単体テスト。"""

from __future__ import annotations

import asyncio
from datetime import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

discord = pytest.importorskip("discord")

from vocaloid_picker.bot import VocaloidPickerBot  # noqa: E402
from vocaloid_picker.config import JST, Settings  # noqa: E402
from vocaloid_picker.nicovideo import PickResult, VideoItem  # noqa: E402
from vocaloid_picker.storage import JsonStore  # noqa: E402


def _make_settings(tmp_path: Path, *, debug_channel_id: int | None = 999) -> Settings:
    """テスト用の Settings インスタンスを生成する。"""
    return Settings(
        token="dummy-token",
        debug_channel_id=debug_channel_id,
        daily_post_time=time(21, 30, tzinfo=JST),
        search_tag="vocaloidオリジナル曲",
        data_dir=tmp_path,
        history_limit=100,
        api_timeout_seconds=5.0,
        log_level="INFO",
    )


def test_bot_sets_daily_post_time_interval(tmp_path: Path) -> None:
    """初期化時に daily_post_task の実行時刻が設定値に反映されることを確認する。"""

    async def _run() -> None:
        bot = VocaloidPickerBot(_make_settings(tmp_path), JsonStore(tmp_path))
        assert bot.daily_post_task.time == [time(21, 30, tzinfo=JST)]
        await bot.close()

    asyncio.run(_run())


def test_on_ready_notifies_debug_channel_only_once(tmp_path: Path) -> None:
    """on_ready が再接続で複数回呼ばれても初回のみデバッグチャンネルへ通知することを確認する。"""

    async def _run() -> None:
        store = JsonStore(tmp_path)
        store.toggle_channel(100)
        bot = VocaloidPickerBot(_make_settings(tmp_path, debug_channel_id=999), store)

        debug_channel = MagicMock()
        debug_channel.send = AsyncMock()
        user_channel = MagicMock()
        user_channel.send = AsyncMock()

        async def _fake_resolve(cid: int) -> Any:
            return {999: debug_channel, 100: user_channel}.get(cid)

        bot.resolve_channel = _fake_resolve  # type: ignore[method-assign]
        bot.change_presence = AsyncMock()  # type: ignore[method-assign]

        await bot.on_ready()
        await bot.on_ready()

        assert bot.change_presence.await_count == 2
        debug_channel.send.assert_awaited_once_with("ｷﾄﾞｳｼﾏｼﾀ！")
        user_channel.send.assert_not_called()
        await bot.close()

    asyncio.run(_run())


def test_daily_post_task_broadcasts_on_success_and_suppresses_on_error(
    tmp_path: Path,
) -> None:
    """定期配信で成功時は登録チャンネルへ配信し、エラー時はデバッグのみ通知することを確認する。"""

    async def _run() -> None:
        store = JsonStore(tmp_path)
        store.toggle_channel(101)
        bot = VocaloidPickerBot(_make_settings(tmp_path, debug_channel_id=999), store)

        debug_channel = MagicMock()
        debug_channel.send = AsyncMock()
        target_channel = MagicMock()
        target_channel.send = AsyncMock()

        async def _fake_resolve(cid: int) -> Any:
            return {999: debug_channel, 101: target_channel}.get(cid)

        bot.resolve_channel = _fake_resolve  # type: ignore[method-assign]

        success_result = PickResult(
            message="今日の新着ボカロ曲だよ！\n\n曲A\nhttps://www.nicovideo.jp/watch/sm1",
            video=VideoItem(content_id="sm1", title="曲A"),
            is_error=False,
            status_code=200,
        )
        error_result = PickResult(
            message="エラー：通信に失敗しました。",
            video=None,
            is_error=True,
            status_code=None,
        )

        with patch(
            "vocaloid_picker.bot.pick_song_message",
            new=AsyncMock(side_effect=[success_result, error_result]),
        ):
            await bot.daily_post_task.coro(bot)
            await bot.daily_post_task.coro(bot)

        # 成功時のみ target_channel に 1 回送信される
        target_channel.send.assert_awaited_once_with(success_result.message)
        # debug_channel には成功サマリーとエラー通知の計 2 回送信される
        assert debug_channel.send.await_count == 2
        last_debug_msg = debug_channel.send.await_args_list[-1].args[0]
        assert "定期配信エラー" in last_debug_msg
        await bot.close()

    asyncio.run(_run())


def test_register_command_permission_and_toggle(tmp_path: Path) -> None:
    """/register が権限不足を拒否し、権限ありの場合は登録・解除を切り替えることを確認する。"""

    async def _run() -> None:
        store = JsonStore(tmp_path)
        bot = VocaloidPickerBot(_make_settings(tmp_path, debug_channel_id=None), store)
        bot._register_commands()

        cmd = bot.tree.get_command("register")
        assert cmd is not None

        # 権限なしユーザー
        no_perm_user = MagicMock(spec=discord.Member)
        no_perm_user.guild_permissions = SimpleNamespace(manage_channels=False)
        interaction_denied = MagicMock()
        interaction_denied.user = no_perm_user
        interaction_denied.channel_id = 555
        interaction_denied.response = MagicMock()
        interaction_denied.response.send_message = AsyncMock()

        await cmd._callback(interaction_denied)
        interaction_denied.response.send_message.assert_awaited_once()
        assert interaction_denied.response.send_message.await_args.kwargs["ephemeral"] is True
        assert store.load_channels() == []

        # 権限ありユーザーで登録 → 解除
        ok_user = MagicMock(spec=discord.Member)
        ok_user.guild_permissions = SimpleNamespace(manage_channels=True)
        interaction_ok = MagicMock()
        interaction_ok.user = ok_user
        interaction_ok.channel_id = 555
        interaction_ok.channel = SimpleNamespace(name="vocaloid")
        interaction_ok.response = MagicMock()
        interaction_ok.response.send_message = AsyncMock()

        await cmd._callback(interaction_ok)
        assert store.load_channels() == [555]
        assert "登録しました" in interaction_ok.response.send_message.await_args.args[0]

        await cmd._callback(interaction_ok)
        assert store.load_channels() == []
        assert "解除しました" in interaction_ok.response.send_message.await_args.args[0]
        await bot.close()

    asyncio.run(_run())


def test_pick_command_defers_and_sends_followup(tmp_path: Path) -> None:
    """/pick コマンドが defer 後に followup.send で選曲結果を返すことを確認する。"""

    async def _run() -> None:
        store = JsonStore(tmp_path)
        bot = VocaloidPickerBot(_make_settings(tmp_path, debug_channel_id=None), store)
        bot._register_commands()

        cmd = bot.tree.get_command("pick")
        assert cmd is not None

        interaction = MagicMock()
        interaction.channel_id = 777
        interaction.response = MagicMock()
        interaction.response.defer = AsyncMock()
        interaction.followup = MagicMock()
        interaction.followup.send = AsyncMock()

        pick_result = PickResult(
            message="今日の新着ボカロ曲だよ！\n\nテスト曲\nhttps://www.nicovideo.jp/watch/sm77",
            video=VideoItem(content_id="sm77", title="テスト曲"),
            is_error=False,
            status_code=200,
        )

        with patch(
            "vocaloid_picker.bot.pick_song_message",
            new=AsyncMock(return_value=pick_result),
        ):
            await cmd._callback(interaction)

        interaction.response.defer.assert_awaited_once()
        interaction.followup.send.assert_awaited_once_with(pick_result.message)
        await bot.close()

    asyncio.run(_run())


def test_close_cancels_task_and_closes_http_session(tmp_path: Path) -> None:
    """close() で HTTP セッションが確実にクローズされることを確認する。"""

    async def _run() -> None:
        import aiohttp

        bot = VocaloidPickerBot(_make_settings(tmp_path), JsonStore(tmp_path))
        bot._http_session = aiohttp.ClientSession()
        session = bot._http_session
        assert not session.closed

        await bot.close()
        assert session.closed

    asyncio.run(_run())
