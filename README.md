# VocaloidPicker

毎日定時（デフォルト 21:00 JST）に前日投稿された VOCALOID 新曲タグを含む動画をニコニコ動画からランダムに1曲選び、Discord で共有する Bot です。

## 主な機能

- **定期共有**: 毎日指定時刻（JST）に前日の新着 VOCALOID 曲から未紹介の1曲を優先してピックアップし、登録チャンネルへ送信します。
- **重複回避履歴**: 紹介済み動画 ID を `data/history.json` に保存し、同じ曲の重複紹介を避けます。
- **チャンネル登録 (`/register`)**: 送信先チャンネルを登録・解除します（サーバー内限定・**チャンネルの管理**権限が必要）。
- **即時紹介 (`/pick`)**: 実行したチャンネルに前日の VOCALOID 新曲を今すぐ1曲紹介します。
- **デバッグ通知**: `DEBUG_CHANNEL_ID` が設定されている場合、初回起動通知や配信サマリー・エラーを通知します。

## 環境変数設定

`.env.example` をコピーして `.env` を作成し、必要な値を設定してください。

| 変数名 | 必須 | デフォルト | 説明 |
| :--- | :--- | :--- | :--- |
| `TOKEN` | 必須 | - | Discord Bot トークン |
| `DEBUG_CHANNEL_ID` | 任意 | 未設定 | デバッグ通知先チャンネル ID（未設定時は通知無効） |
| `DAILY_POST_TIME` | 任意 | `21:00` | 毎日投稿する時刻（JST、`HH:MM` 形式） |
| `SEARCH_TAG` | 任意 | `vocaloidオリジナル曲` | ニコニコ動画スナップショット検索 API の完全一致タグ |
| `DATA_DIR` | 任意 | `data` | `channels.json` / `history.json` の保存先ディレクトリ |
| `HISTORY_LIMIT` | 任意 | `1000` | 履歴として保持する最大曲数 |
| `API_TIMEOUT_SECONDS` | 任意 | `10.0` | ニコニコ動画 API のタイムアウト秒数 |
| `LOG_LEVEL` | 任意 | `INFO` | ログレベル（`DEBUG` / `INFO` / `WARNING` / `ERROR` / `CRITICAL`） |

## 起動方法

### 1. Docker Compose での起動（推奨）

```bash
cp .env.example .env
# .env を編集して TOKEN を設定
mkdir -p data

# ビルドおよびバックグラウンド起動
docker compose up -d --build

# ホスト側の UID/GID が 1000 以外の場合は明示して ./data の権限を合わせる
UID=$(id -u) GID=$(id -g) docker compose up -d --build

# ログ確認
docker compose logs -f
```

### 2. ローカル (Python 直接実行)

Python 3.12 以上を推奨します。

```bash
pip install -r requirements.txt
cp .env.example .env
python Main.py
```

## 開発・テスト

```bash
pip install pytest flake8 mypy
flake8 vocaloid_picker Main.py tests
mypy vocaloid_picker Main.py
pytest -v
```
