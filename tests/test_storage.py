"""vocaloid_picker.storage の単体テスト。"""

from __future__ import annotations

import json
from pathlib import Path

from vocaloid_picker.storage import JsonStore


def test_store_initial_empty(tmp_path: Path) -> None:
    """初期状態（ファイルなし）で空リストが返ることを確認する。"""
    store = JsonStore(tmp_path)
    assert store.load_channels() == []
    assert store.load_history() == []


def test_toggle_channel_persists_and_removes(tmp_path: Path) -> None:
    """チャンネルの登録・解除が永続化され、再読み込みしても維持されることを確認する。"""
    store = JsonStore(tmp_path)

    assert store.toggle_channel(101) is True
    assert store.toggle_channel(202) is True
    assert store.load_channels() == [101, 202]

    # 別インスタンスから再読み込みして永続化を確認
    reloaded = JsonStore(tmp_path)
    assert reloaded.load_channels() == [101, 202]

    assert reloaded.toggle_channel(101) is False
    assert reloaded.load_channels() == [202]

    # 一時ファイルが残っていないことを確認
    tmp_files = [p for p in tmp_path.iterdir() if p.name.endswith(".tmp")]
    assert tmp_files == []


def test_add_history_deduplicates_and_truncates(tmp_path: Path) -> None:
    """履歴の重複移動と history_limit 超過時の切り詰めを確認する。"""
    store = JsonStore(tmp_path, history_limit=3)

    store.add_history("sm1")
    store.add_history("sm2")
    store.add_history("sm3")
    assert store.load_history() == ["sm1", "sm2", "sm3"]

    # 重複追加時は末尾へ移動する
    store.add_history("sm1")
    assert store.load_history() == ["sm2", "sm3", "sm1"]

    # 上限超過時は古いものから切り詰められる
    store.add_history("sm4")
    assert store.load_history() == ["sm3", "sm1", "sm4"]


def test_corrupted_json_is_backed_up_and_recovered(tmp_path: Path) -> None:
    """破損した JSON ファイルが退避され、空リストとして安全に復旧することを確認する。"""
    channels_path = tmp_path / "channels.json"
    channels_path.write_text("{broken json", encoding="utf-8")

    store = JsonStore(tmp_path)
    assert store.load_channels() == []
    assert (tmp_path / "channels.json.corrupted").exists()

    # 構造不正 JSON も同様に退避・復旧される
    history_path = tmp_path / "history.json"
    history_path.write_text(json.dumps({"history": "not-a-list"}), encoding="utf-8")
    assert store.load_history() == []
    assert (tmp_path / "history.json.corrupted").exists()
