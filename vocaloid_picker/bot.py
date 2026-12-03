"""Discord Bot クライアントおよびスラッシュコマンド・定期配信タスク。"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Any

import aiohttp
import discord
from discord import app_commands
from discord.ext import tasks

from vocaloid_picker.config import JST, Settings
from vocaloid_picker.dispatcher import broadcast_to_channels, send_debug_notice
from vocaloid_picker.nicovideo import pick_song_message
from vocaloid_picker.storage import JsonStore

logger = logging.getLogger(__name__)


class VocaloidPickerBot(discord.Client):
    """毎日定時に VOCALOID 新曲を配信する Discord Bot。"""

    def __init__(self, settings: Settings, store: JsonStore) -> None:
        intents = discord.Intents.default()
        super().__init__(intents=intents)
        self.settings = settings
        self.store = store
        self.tree = app_commands.CommandTree(self)
        self._http_session: aiohttp.ClientSession | None = None
        self._startup_notified = False
        self._pick_lock = asyncio.Lock()

        # 環境変数で指定された JST 時刻に合わせて定期タスクの間隔を更新する
        self.daily_post_task.change_interval(time=self.settings.daily_post_time)

    async def setup_hook(self) -> None:
        """HTTP セッション初期化・コマンド同期・定期タスク開始を行う。"""
        self._http_session = aiohttp.ClientSession()
        self._register_commands()
        await self.tree.sync()
        if not self.daily_post_task.is_running():
            self.daily_post_task.start()

    async def close(self) -> None:
        """定期タスクと HTTP セッションを安全に終了する。"""
        if self.daily_post_task.is_running():
            self.daily_post_task.cancel()
        if self._http_session is not None and not self._http_session.closed:
            await self._http_session.close()
        await super().close()

    async def resolve_channel(self, channel_id: int) -> Any | None:
        """キャッシュまたは API からチャンネルを取得し、送信可能な場合のみ返す。"""
        channel = self.get_channel(channel_id)
        if channel is None:
            try:
                channel = await self.fetch_channel(channel_id)
            except (discord.NotFound, discord.Forbidden, discord.HTTPException) as exc:
                logger.warning("チャンネル %s の取得に失敗しました: %s", channel_id, exc)
                return None

        if not hasattr(channel, "send"):
            logger.warning("チャンネル %s はテキスト送信非対応です。", channel_id)
            return None
        return channel

    async def on_ready(self) -> None:
        """Bot 準備完了時のログ出力・ステータス設定・初回起動通知を行う。"""
        now_jst = datetime.now(JST).isoformat()
        logger.info("起動しました。%s (user=%s)", now_jst, self.user)
        await self.change_presence(activity=discord.Game("今後千年草も生えない砂の惑星"))

        # 再接続時の重複通知を防ぐため、初回起動時のみデバッグチャンネルへ通知する
        if not self._startup_notified:
            self._startup_notified = True
            await send_debug_notice(
                self,
                self.settings.debug_channel_id,
                "ｷﾄﾞｳｼﾏｼﾀ！",
            )

    @tasks.loop(hours=24)
    async def daily_post_task(self) -> None:
        """毎日指定時刻に前日の新着ボカロ曲を登録チャンネルへ配信する。"""
        if self._http_session is None or self._http_session.closed:
            self._http_session = aiohttp.ClientSession()

        try:
            async with self._pick_lock:
                result = await pick_song_message(
                    self._http_session,
                    self.store,
                    search_tag=self.settings.search_tag,
                    timeout_seconds=self.settings.api_timeout_seconds,
                )

            if result.is_error:
                logger.error("定期配信の楽曲取得に失敗しました: %s", result.message)
                await send_debug_notice(
                    self,
                    self.settings.debug_channel_id,
                    f"定期配信エラー: {result.message}",
                )
                return

            channels = self.store.load_channels()
            await broadcast_to_channels(
                self,
                channels,
                result.message,
                debug_channel_id=self.settings.debug_channel_id,
            )
        except Exception as exc:
            logger.exception("定期配信タスクで予期しないエラーが発生しました: %s", exc)
            await send_debug_notice(
                self,
                self.settings.debug_channel_id,
                f"定期配信タスク例外: {exc}",
            )

    @daily_post_task.before_loop
    async def _before_daily_post_task(self) -> None:
        """定期タスク初回実行前にクライアントの準備完了を待機する。"""
        await self.wait_until_ready()

    def _register_commands(self) -> None:
        """スラッシュコマンドを CommandTree に登録する。"""

        @self.tree.command(
            name="register",
            description="メッセージを送信させたいチャンネルを登録します。既に登録されている場合は解除します。",
        )
        @app_commands.guild_only()
        @app_commands.default_permissions(manage_channels=True)
        async def register_command(interaction: discord.Interaction) -> None:
            if not isinstance(interaction.user, discord.Member) or (
                not interaction.user.guild_permissions.manage_channels
            ):
                await interaction.response.send_message(
                    "このコマンドを実行するには「チャンネルの管理」権限が必要です。",
                    ephemeral=True,
                )
                return

            channel_id = interaction.channel_id
            if channel_id is None:
                await interaction.response.send_message(
                    "チャンネル情報を取得できませんでした。",
                    ephemeral=True,
                )
                return

            channel_name = getattr(interaction.channel, "name", "unknown")
            added = self.store.toggle_channel(channel_id)
            action = "登録" if added else "解除"
            response_text = f"{channel_id}({channel_name}) を{action}しました。"
            await interaction.response.send_message(response_text)
            await send_debug_notice(
                self,
                self.settings.debug_channel_id,
                f"/register 実行 by {interaction.user}: {response_text}",
            )

        @self.tree.command(
            name="pick",
            description="前日投稿されたVOCALOID新曲からランダムに1曲紹介します。",
        )
        async def pick_command(interaction: discord.Interaction) -> None:
            await interaction.response.defer()
            if self._http_session is None or self._http_session.closed:
                self._http_session = aiohttp.ClientSession()

            async with self._pick_lock:
                result = await pick_song_message(
                    self._http_session,
                    self.store,
                    search_tag=self.settings.search_tag,
                    timeout_seconds=self.settings.api_timeout_seconds,
                )

            await interaction.followup.send(result.message)
            await send_debug_notice(
                self,
                self.settings.debug_channel_id,
                f"/pick 実行 (channel={interaction.channel_id}): {result.message}",
            )

        @self.tree.error
        async def on_app_command_error(
            interaction: discord.Interaction,
            error: app_commands.AppCommandError,
        ) -> None:
            await self._on_app_command_error(interaction, error)

    async def _on_app_command_error(
        self,
        interaction: discord.Interaction,
        error: app_commands.AppCommandError,
    ) -> None:
        """スラッシュコマンド実行時のエラーをユーザーへ分かりやすく返却する。"""
        if isinstance(error, app_commands.MissingPermissions):
            message = "このコマンドを実行する権限がありません。"
        elif isinstance(error, app_commands.NoPrivateMessage):
            message = "このコマンドはサーバー内のチャンネルでのみ実行できます。"
        else:
            logger.exception("スラッシュコマンド実行エラー: %s", error)
            message = "コマンドの実行中にエラーが発生しました。時間をおいて再度お試しください。"

        if interaction.response.is_done():
            await interaction.followup.send(message, ephemeral=True)
        else:
            await interaction.response.send_message(message, ephemeral=True)
