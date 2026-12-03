"""チャンネル配信およびデバッグ通知のオーケストレーション層（discord.py 非依存）。"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol

logger = logging.getLogger(__name__)


class SendableChannel(Protocol):
    """メッセージを送信できるチャンネルの最小インターフェース。"""

    id: int
    name: str

    async def send(self, content: str) -> Any:
        """チャンネルへテキストメッセージを送信する。"""


class ChannelResolver(Protocol):
    """チャンネルIDから送信可能チャンネルを解決するインターフェース。"""

    async def resolve_channel(self, channel_id: int) -> SendableChannel | None:
        """チャンネルIDに対応するチャンネルを返す。解決不可なら None。"""


@dataclass(frozen=True)
class DispatchSummary:
    """一斉配信の結果サマリー。"""

    total: int
    succeeded: int
    failed_channel_ids: tuple[int, ...]


async def send_debug_notice(
    resolver: ChannelResolver,
    debug_channel_id: int | None,
    message: str,
) -> bool:
    """デバッグチャンネルへ通知を送る。未設定・失敗時も例外を送出しない。"""
    if debug_channel_id is None:
        logger.debug("DEBUG_CHANNEL_ID が未設定のため通知をスキップ: %s", message)
        return False

    try:
        channel = await resolver.resolve_channel(debug_channel_id)
        if channel is None:
            logger.warning("デバッグチャンネルが見つかりません: %s", debug_channel_id)
            return False
        await channel.send(message)
        return True
    except Exception as exc:
        logger.warning(
            "デバッグチャンネル (%s) への送信に失敗しました: %s",
            debug_channel_id,
            exc,
        )
        return False


async def broadcast_to_channels(
    resolver: ChannelResolver,
    channel_ids: Sequence[int],
    message: str,
    *,
    debug_channel_id: int | None = None,
) -> DispatchSummary:
    """登録された全チャンネルへ独立して送信し、サマリーをデバッグチャンネルへ通知する。"""
    total = len(channel_ids)
    if total == 0:
        logger.warning("登録チャンネルが0件のため配信をスキップしました。")
        await send_debug_notice(
            resolver,
            debug_channel_id,
            "配信スキップ: 登録チャンネルがありません。",
        )
        return DispatchSummary(total=0, succeeded=0, failed_channel_ids=())

    succeeded = 0
    failed_ids: list[int] = []

    for channel_id in channel_ids:
        try:
            channel = await resolver.resolve_channel(channel_id)
            if channel is None:
                logger.warning("送信先チャンネルが見つかりません: %s", channel_id)
                failed_ids.append(channel_id)
                continue
            await channel.send(message)
            succeeded += 1
        except Exception as exc:
            logger.warning("チャンネル %s への送信に失敗しました: %s", channel_id, exc)
            failed_ids.append(channel_id)

    summary = DispatchSummary(
        total=total,
        succeeded=succeeded,
        failed_channel_ids=tuple(failed_ids),
    )

    debug_text = f"Sent message to {summary.succeeded}/{summary.total} channels: {message}"
    if summary.failed_channel_ids:
        failed_str = ", ".join(str(cid) for cid in summary.failed_channel_ids)
        debug_text += f"\n(失敗チャンネル: {failed_str})"

    await send_debug_notice(resolver, debug_channel_id, debug_text)
    return summary
