# VocaloidPicker

[English](./README.md) | 日本語

毎日定時（デフォルト `21:00` JST）に、前日（JST）に投稿された VOCALOID 新曲タグを含む動画をニコニコ動画からランダムに 1 曲選び、Discord へ共有する Node.js 24 / TypeScript 製 Bot です。

## 主な機能

- **定時配信**: `croner` により毎日 `DAILY_POST_TIME`（`Asia/Tokyo`）に起動し、登録済みチャンネルへ前日の新着 VOCALOID 曲を 1 曲送信します。
- **重複回避履歴**: 紹介済み動画 ID を `data/history.json` に保存（最大 `HISTORY_LIMIT` 件）し、未紹介の曲を優先して選出します。
- **HTML エンティティデコード**: `he` を用いて動画タイトル内の `&amp;` や `&quot;` 等をデコードしてから送信します。
- **スラッシュコマンド**: 配信先を管理する `/register` と、その場で 1 曲紹介する `/pick` を提供します。
- **デバッグ通知**: `DEBUG_CHANNEL_ID` 設定時、初回起動通知・配信サマリー・エラー通知を専用チャンネルへ送信します。

## スラッシュコマンド

| コマンド      | 実行条件 / 必要権限                  | 説明                                                                               |
| :------------ | :----------------------------------- | :--------------------------------------------------------------------------------- |
| `/register`   | サーバー内限定・**チャンネルの管理** | 実行したチャンネルを定期配信先に登録します。登録済みの場合は解除します。           |
| `/pick`       | サーバー / DM・全員                  | 前日（JST）の新着 VOCALOID 曲をその場で 1 曲ランダムに取得して紹介します。         |
| `/test-admin` | サーバー内限定・**管理者**           | 実行者のみ（Ephemeral）にテスト投稿を返信します（`history.json` は更新しません）。 |

## Discord Bot の事前準備

1. [Discord Developer Portal](https://discord.com/developers/applications) でアプリケーションと Bot を作成します。
2. **Bot** タブから Bot トークンを取得します。本 Bot は `GatewayIntentBits.Guilds` のみを使用するため、Privileged Gateway Intents の有効化は不要です。
3. **OAuth2 > URL Generator** で以下のスコープ・権限を選択し、対象サーバーへ招待します。
   - **Scopes**: `bot`, `applications.commands`
   - **Bot Permissions**: `View Channels`, `Send Messages`, `Embed Links`

## 環境変数設定

`.env.example` をコピーして `.env` を作成し、必要な値を設定してください。

| 変数名                | 必須 | デフォルト             | 説明                                                                   |
| :-------------------- | :--- | :--------------------- | :--------------------------------------------------------------------- |
| `TOKEN`               | 必須 | -                      | Discord Bot トークン                                                   |
| `DEBUG_CHANNEL_ID`    | 任意 | 未設定                 | 初回起動通知・配信サマリー・エラー通知を送るチャンネル ID（Snowflake） |
| `DAILY_POST_TIME`     | 任意 | `21:00`                | 毎日投稿する時刻（JST、`HH:MM` 形式）                                  |
| `SEARCH_TAG`          | 任意 | `vocaloidオリジナル曲` | ニコニコ動画スナップショット検索 API v2 の完全一致タグ                 |
| `DATA_DIR`            | 任意 | `data`                 | `channels.json` / `history.json` の保存先ディレクトリ                  |
| `HISTORY_LIMIT`       | 任意 | `1000`                 | `history.json` に保持する履歴の最大件数                                |
| `API_TIMEOUT_SECONDS` | 任意 | `10.0`                 | ニコニコ動画 API リクエストのタイムアウト秒数                          |
| `LOG_LEVEL`           | 任意 | `INFO`                 | ログレベル（`DEBUG` / `INFO` / `WARNING` / `ERROR` / `CRITICAL`）      |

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

### 2. ローカル実行（Node.js 24 以上）

```bash
npm ci
cp .env.example .env
# .env を編集して TOKEN を設定

# 開発モード（tsx によるウォッチ実行）
npm run dev

# 本番ビルドおよび実行
npm run build
npm start
```

## データ永続化と障害時の挙動

- **アトミック書き込み**: `data/channels.json` および `data/history.json` は一時ファイルへ書き込み `fsync` を行ったうえで `rename` 置換するため、書き込み途中の破損を防ぎます。
- **Python 版との互換性**: 旧 Python 版が生成した数値配列形式の `channels.json` も、64-bit Snowflake の精度劣化なしで読み込めます。
- **破損ファイルの自動退避**: JSON が破損・構造不正な場合は `*.corrupted` へ退避し、空リストとして安全に復旧します。
- **定時配信エラーの抑止**: 定時配信時にニコニコ API 取得が失敗した場合、エラー文はログと `DEBUG_CHANNEL_ID` のみに通知し、登録チャンネルへの誤爆送信を防ぎます。

## 開発・テスト

```bash
npm run lint       # Biome による Lint・フォーマットチェック
npm run lint:fix   # Biome による自動修正
npm run typecheck  # TypeScript による src/ と tests/ の型チェック
npm test           # Vitest 単体テストの実行
npm run build      # src/ を dist/ へコンパイル
npm run pick:cli   # ニコニコ API 取得・選曲のローカル単体実行
```

## ディレクトリ構成

```text
.
├── src/
│   ├── bot.ts         # Discord クライアント、スラッシュコマンド、Cron スケジューラ
│   ├── config.ts      # 環境変数読み込みおよびバリデーション
│   ├── dispatcher.ts  # チャンネル単位の配信制御・デバッグ通知
│   ├── logger.ts      # JST タイムスタンプ付き構造化ロガー
│   ├── main.ts        # エントリポイントおよび Graceful Shutdown (SIGINT/SIGTERM)
│   └── nicovideo.ts   # ニコニコ動画スナップショット検索 API v2 クライアント・選曲ロジック
├── tests/             # Vitest 単体テストスイート
├── Dockerfile         # node:24-slim マルチステージビルド（非 root 実行）
├── docker-compose.yml
├── biome.json
├── tsconfig.json
└── vitest.config.ts
```

## トラブルシューティング

- **Docker で `./data` への書き込みが `EACCES` になる**: ホスト側に `data/` ディレクトリを作成した上で、`UID=$(id -u) GID=$(id -g) docker compose up -d --build` で再ビルドしてください。
- **スラッシュコマンドが表示されない**: Bot 招待時に `applications.commands` スコープが含まれているか確認してください。また、グローバルコマンドの反映には数分かかる場合があります。
- **曲が 0 件になる（`昨日は対象のボカロ新曲が見つかりませんでした。`）**: `.env` の `SEARCH_TAG` がニコニコ動画のタグと完全一致（`tagsExact`）しているか確認してください。
