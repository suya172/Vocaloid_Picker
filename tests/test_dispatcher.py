"""vocaloid_picker.dispatcher の単体テスト。"""

from __future__ import annotations

import asyncio

from vocaloid_picker.dispatcher import broadcast_to_channels, send_debug_notice


class _FakeChannel:
    """送信先チャンネルのモック。"""

    def __init__(self, channel_id: int, name: str, *, fail: bool = False) -> None:
        self.id = channel_id
        self.name = name
        self._fail = fail
        self.sent_messages: list[str] = []

    async def send(self, content: str) -> None:
        if self._fail:
            raise RuntimeError(f"send failed for {self.id}")
        self.sent_messages.append(content)


class _FakeResolver:
    """ChannelResolver のモック。"""

    def __init__(self, channels: dict[int, _FakeChannel]) -> None:
        self._channels = channels

    async def resolve_channel(self, channel_id: int) -> _FakeChannel | None:
        return self._channels.get(channel_id)


def test_broadcast_continues_on_channel_failures() -> None:
    """一部チャンネルの解決失敗や送信例外が起きても残りの配信が継続されることを確認する。"""
    ch1 = _FakeChannel(1, "general")
    ch2 = _FakeChannel(2, "broken", fail=True)
    ch4 = _FakeChannel(4, "vocaloid")
    debug_ch = _FakeChannel(999, "debug")

    resolver = _FakeResolver({1: ch1, 2: ch2, 4: ch4, 999: debug_ch})
    summary = asyncio.run(
        broadcast_to_channels(
            resolver,
            [1, 2, 3, 4],
            "新着曲メッセージ",
            debug_channel_id=999,
        )
    )

    assert summary.total == 4
    assert summary.succeeded == 2
    assert summary.failed_channel_ids == (2, 3)
    assert ch1.sent_messages == ["新着曲メッセージ"]
    assert ch4.sent_messages == ["新着曲メッセージ"]
    assert len(debug_ch.sent_messages) == 1
    assert "2/4 channels" in debug_ch.sent_messages[0]
    assert "2, 3" in debug_ch.sent_messages[0]


def test_send_debug_notice_handles_none_and_failures() -> None:
    """デバッグチャンネル未設定・失敗時も例外を送出しないことを確認する。"""
    resolver = _FakeResolver({999: _FakeChannel(999, "debug", fail=True)})

    assert asyncio.run(send_debug_notice(resolver, None, "test")) is False
    assert asyncio.run(send_debug_notice(resolver, 888, "test")) is False
    assert asyncio.run(send_debug_notice(resolver, 999, "test")) is False
