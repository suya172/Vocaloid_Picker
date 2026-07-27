# VocaloidPicker

毎日21:00に前日投稿されたVOCALOID新曲タグを含む動画をランダムに一つ選んでDiscordで共有するDiscordボットです。

## 機能

- **定期共有**: 毎日 21:00 に前日のVOCALOID新曲から1曲ピックアップして送信。
- **チャンネル登録**: スラッシュコマンド `/register` で送信先チャンネルを追加・解除。
- **デバッグ通知**: 起動時やメッセージ送信ログを `DEBUG_CHANNEL_ID` へ通知。

## 設定

### 1. `.env` ファイルの作成

ルートディレクトリに `.env` ファイルを作成し、以下の環境変数を設定してください。

```env
TOKEN=your_discord_bot_token_here
DEBUG_CHANNEL_ID=your_debug_channel_id_here
```

---

## 起動方法 (Docker / Azure VM)

### 1. Docker Compose での起動（推奨）

```bash
# ビルドおよびバックグラウンド起動
docker compose up -d --build

# ログ確認
docker compose logs -f
```

### 2. ローカル (Python直接実行)

```bash
pip install -r requirements.txt
python Main.py
```
