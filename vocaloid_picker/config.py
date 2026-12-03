"""環境変数の読み込み・バリデーションおよびロギング設定モジュール。"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import time
from pathlib import Path
from zoneinfo import ZoneInfo

import dotenv

# 日本標準時 (JST)
JST = ZoneInfo("Asia/Tokyo")

_TIME_PATTERN = re.compile(r"^(\d{2}):(\d{2})$")
_VALID_LOG_LEVELS = frozenset({"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"})


class ConfigError(ValueError):
    """環境変数または設定値が不正な場合に送出される例外。"""


def parse_daily_post_time(value: str) -> time:
    """HH:MM 形式の時刻文字列を検証し、JST タイムゾーン付きの time を返す。"""
    stripped = value.strip()
    match = _TIME_PATTERN.fullmatch(stripped)
    if match is None:
        raise ConfigError(
            f"DAILY_POST_TIME の形式が不正です: {value!r}（HH:MM 形式で指定してください）"
        )

    hour = int(match.group(1))
    minute = int(match.group(2))
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ConfigError(
            f"DAILY_POST_TIME の時刻が範囲外です: {value!r}（00:00〜23:59 の範囲で指定してください）"
        )

    return time(hour=hour, minute=minute, tzinfo=JST)


def _parse_positive_int(raw: str, name: str) -> int:
    """正の整数として環境変数をパースする。"""
    try:
        parsed = int(raw.strip())
    except ValueError as exc:
        raise ConfigError(f"{name} は正の整数で指定してください: {raw!r}") from exc
    if parsed <= 0:
        raise ConfigError(f"{name} は 1 以上の整数で指定してください: {raw!r}")
    return parsed


def _parse_positive_float(raw: str, name: str) -> float:
    """正の浮動小数点数として環境変数をパースする。"""
    try:
        parsed = float(raw.strip())
    except ValueError as exc:
        raise ConfigError(f"{name} は正の数値で指定してください: {raw!r}") from exc
    if parsed <= 0:
        raise ConfigError(f"{name} は 0 より大きい数値で指定してください: {raw!r}")
    return parsed


@dataclass(frozen=True)
class Settings:
    """アプリケーション全体の設定を保持する不変データクラス。"""

    token: str
    debug_channel_id: int | None
    daily_post_time: time
    search_tag: str
    data_dir: Path
    history_limit: int
    api_timeout_seconds: float
    log_level: str

    @classmethod
    def from_env(
        cls,
        environ: Mapping[str, str] | None = None,
        *,
        load_dotenv_file: bool = True,
    ) -> Settings:
        """環境変数から設定を読み込み、不正値があれば ConfigError を送出する。"""
        if environ is None:
            if load_dotenv_file:
                dotenv.load_dotenv()
            env: Mapping[str, str] = os.environ
        else:
            env = environ

        token = env.get("TOKEN", "").strip()
        if not token:
            raise ConfigError("環境変数 TOKEN が設定されていません。")

        raw_debug_id = env.get("DEBUG_CHANNEL_ID", "").strip()
        debug_channel_id = (
            _parse_positive_int(raw_debug_id, "DEBUG_CHANNEL_ID") if raw_debug_id else None
        )

        raw_post_time = env.get("DAILY_POST_TIME", "21:00")
        daily_post_time = parse_daily_post_time(raw_post_time)

        search_tag = env.get("SEARCH_TAG", "vocaloidオリジナル曲").strip()
        if not search_tag:
            raise ConfigError("環境変数 SEARCH_TAG を空文字にすることはできません。")

        raw_data_dir = env.get("DATA_DIR", "data").strip()
        if not raw_data_dir:
            raise ConfigError("環境変数 DATA_DIR を空文字にすることはできません。")
        data_dir = Path(raw_data_dir)

        raw_history_limit = env.get("HISTORY_LIMIT", "1000")
        history_limit = _parse_positive_int(raw_history_limit, "HISTORY_LIMIT")

        raw_timeout = env.get("API_TIMEOUT_SECONDS", "10.0")
        api_timeout_seconds = _parse_positive_float(raw_timeout, "API_TIMEOUT_SECONDS")

        log_level = env.get("LOG_LEVEL", "INFO").strip().upper()
        if log_level not in _VALID_LOG_LEVELS:
            valid = ", ".join(sorted(_VALID_LOG_LEVELS))
            raise ConfigError(
                f"LOG_LEVEL が不正です: {log_level!r}（{valid} のいずれかを指定してください）"
            )

        return cls(
            token=token,
            debug_channel_id=debug_channel_id,
            daily_post_time=daily_post_time,
            search_tag=search_tag,
            data_dir=data_dir,
            history_limit=history_limit,
            api_timeout_seconds=api_timeout_seconds,
            log_level=log_level,
        )


def configure_logging(level_name: str) -> None:
    """標準ロギングを構造化しやすいフォーマットで初期化する。"""
    level = getattr(logging, level_name.upper(), logging.INFO)
    logging.basicConfig(
        level=level,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
        force=True,
    )
