"""チャンネル一覧および送信履歴のアトミック JSON 永続化ストア。"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)


class JsonStore:
    """channels.json と history.json を安全に読み書きする永続化クラス。"""

    def __init__(self, data_dir: Path, history_limit: int = 1000) -> None:
        if history_limit <= 0:
            raise ValueError("history_limit は 1 以上の整数を指定してください。")
        self._data_dir = data_dir
        self._history_limit = history_limit
        self._channels_path = data_dir / "channels.json"
        self._history_path = data_dir / "history.json"
        self._lock = threading.Lock()

    @property
    def channels_path(self) -> Path:
        """チャンネル設定ファイルのパス。"""
        return self._channels_path

    @property
    def history_path(self) -> Path:
        """送信履歴ファイルのパス。"""
        return self._history_path

    def _atomic_write_json(self, path: Path, payload: dict[str, Any]) -> None:
        """一時ファイルへ書き込み fsync したうえでアトミックに置換する。"""
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=path.parent,
                prefix=f".{path.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp_file:
                tmp_path = Path(tmp_file.name)
                json.dump(payload, tmp_file, ensure_ascii=False, indent=2)
                tmp_file.write("\n")
                tmp_file.flush()
                os.fsync(tmp_file.fileno())
            os.replace(tmp_path, path)
        except Exception:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    logger.warning("一時ファイルの削除に失敗しました: %s", tmp_path)
            raise

    def _backup_corrupted_file(self, path: Path) -> None:
        """破損した JSON ファイルを .corrupted へ退避し、クラッシュループを防ぐ。"""
        corrupted_path = path.with_suffix(path.suffix + ".corrupted")
        try:
            os.replace(path, corrupted_path)
            logger.warning("破損ファイルを退避しました: %s -> %s", path, corrupted_path)
        except OSError as exc:
            logger.warning("破損ファイルの退避に失敗しました (%s): %s", path, exc)

    def _read_json(self, path: Path, key: str) -> list[Any]:
        """JSON ファイルから指定キーのリストを読み込む。破損時は退避して空リストを返す。"""
        if not path.exists():
            return []
        try:
            raw_text = path.read_text(encoding="utf-8")
            parsed = json.loads(raw_text)
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("JSON 読み込みに失敗したため空データとして復旧します (%s): %s", path, exc)
            self._backup_corrupted_file(path)
            return []

        if not isinstance(parsed, dict) or not isinstance(parsed.get(key), list):
            logger.warning(
                "JSON 構造が不正なため空データとして復旧します (%s, key=%s)",
                path,
                key,
            )
            self._backup_corrupted_file(path)
            return []

        return parsed[key]

    def _load_channels_unlocked(self) -> list[int]:
        """ロック取得済み前提でチャンネルID一覧を読み込み、整数重複排除して返す。"""
        raw_items = self._read_json(self._channels_path, "channels")
        result: list[int] = []
        seen: set[int] = set()
        for item in raw_items:
            if isinstance(item, int) and not isinstance(item, bool) and item > 0:
                if item not in seen:
                    seen.add(item)
                    result.append(item)
        return result

    def load_channels(self) -> list[int]:
        """登録済みチャンネルIDの一覧を返す。"""
        with self._lock:
            return self._load_channels_unlocked()

    def toggle_channel(self, channel_id: int) -> bool:
        """チャンネルを登録または解除し、登録された場合 True、解除された場合 False を返す。"""
        with self._lock:
            channels = self._load_channels_unlocked()
            if channel_id in channels:
                channels.remove(channel_id)
                added = False
            else:
                channels.append(channel_id)
                added = True
            self._atomic_write_json(self._channels_path, {"channels": channels})
            return added

    def _load_history_unlocked(self) -> list[str]:
        """ロック取得済み前提で履歴を読み込む。"""
        raw_items = self._read_json(self._history_path, "history")
        result: list[str] = []
        seen: set[str] = set()
        for item in raw_items:
            if isinstance(item, str) and item:
                if item not in seen:
                    seen.add(item)
                    result.append(item)
        return result

    def load_history(self) -> list[str]:
        """紹介済み動画IDの履歴一覧を返す。"""
        with self._lock:
            return self._load_history_unlocked()

    def add_history(self, content_id: str) -> list[str]:
        """動画IDを履歴末尾に追加（重複時は最新位置へ移動）し、上限超過分を切り詰める。"""
        if not content_id:
            return self.load_history()

        with self._lock:
            history = self._load_history_unlocked()
            if content_id in history:
                history.remove(content_id)
            history.append(content_id)
            if len(history) > self._history_limit:
                history = history[-self._history_limit:]
            self._atomic_write_json(self._history_path, {"history": history})
            return list(history)
