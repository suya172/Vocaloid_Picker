"""vocaloid_picker.config の単体テスト。"""

from __future__ import annotations

from datetime import time
from pathlib import Path

import pytest

from vocaloid_picker.config import JST, ConfigError, Settings


def test_settings_from_env_defaults() -> None:
    """必須環境変数のみでデフォルト値が正しく適用されることを確認する。"""
    settings = Settings.from_env({"TOKEN": "test-token"}, load_dotenv_file=False)

    assert settings.token == "test-token"
    assert settings.debug_channel_id is None
    assert settings.daily_post_time == time(21, 0, tzinfo=JST)
    assert settings.search_tag == "vocaloidオリジナル曲"
    assert settings.data_dir == Path("data")
    assert settings.history_limit == 1000
    assert settings.api_timeout_seconds == 10.0
    assert settings.log_level == "INFO"


def test_settings_from_env_custom_values() -> None:
    """すべての環境変数をカスタム指定した場合に正しく読み込まれることを確認する。"""
    settings = Settings.from_env(
        {
            "TOKEN": "  my-token  ",
            "DEBUG_CHANNEL_ID": "123456789",
            "DAILY_POST_TIME": "08:30",
            "SEARCH_TAG": "初音ミク",
            "DATA_DIR": "/tmp/voca_data",
            "HISTORY_LIMIT": "50",
            "API_TIMEOUT_SECONDS": "5.5",
            "LOG_LEVEL": "debug",
        },
        load_dotenv_file=False,
    )

    assert settings.token == "my-token"
    assert settings.debug_channel_id == 123456789
    assert settings.daily_post_time == time(8, 30, tzinfo=JST)
    assert settings.search_tag == "初音ミク"
    assert settings.data_dir == Path("/tmp/voca_data")
    assert settings.history_limit == 50
    assert settings.api_timeout_seconds == 5.5
    assert settings.log_level == "DEBUG"


@pytest.mark.parametrize("token", ["", "   "])
def test_settings_missing_token_raises(token: str) -> None:
    """TOKEN が空または空白のみの場合に ConfigError となることを確認する。"""
    with pytest.raises(ConfigError, match="TOKEN"):
        Settings.from_env({"TOKEN": token}, load_dotenv_file=False)


@pytest.mark.parametrize("debug_id", ["abc", "0", "-10"])
def test_settings_invalid_debug_channel_id_raises(debug_id: str) -> None:
    """DEBUG_CHANNEL_ID が正の整数でない場合に ConfigError となることを確認する。"""
    with pytest.raises(ConfigError, match="DEBUG_CHANNEL_ID"):
        Settings.from_env(
            {"TOKEN": "ok", "DEBUG_CHANNEL_ID": debug_id},
            load_dotenv_file=False,
        )


@pytest.mark.parametrize("post_time", ["25:00", "12:60", "9:00", "2100", "abc"])
def test_settings_invalid_daily_post_time_raises(post_time: str) -> None:
    """DAILY_POST_TIME の形式または時刻範囲が不正な場合に ConfigError となることを確認する。"""
    with pytest.raises(ConfigError, match="DAILY_POST_TIME"):
        Settings.from_env(
            {"TOKEN": "ok", "DAILY_POST_TIME": post_time},
            load_dotenv_file=False,
        )


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("HISTORY_LIMIT", "0"),
        ("HISTORY_LIMIT", "abc"),
        ("API_TIMEOUT_SECONDS", "0"),
        ("API_TIMEOUT_SECONDS", "-1.5"),
        ("API_TIMEOUT_SECONDS", "nan_str"),
        ("SEARCH_TAG", "   "),
        ("LOG_LEVEL", "TRACE"),
    ],
)
def test_settings_invalid_other_fields_raise(key: str, value: str) -> None:
    """各種オプション環境変数が不正な場合に ConfigError となることを確認する。"""
    with pytest.raises(ConfigError):
        Settings.from_env({"TOKEN": "ok", key: value}, load_dotenv_file=False)
