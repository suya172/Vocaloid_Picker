# VocaloidPicker

English | [日本語](./README.ja.md)

A TypeScript Discord bot running on Node.js 24 that picks one random newly uploaded VOCALOID song from the previous day (JST) on Niconico Video and shares it daily at a scheduled time (default: `21:00` JST).

## Features

- **Daily Scheduled Sharing**: Runs once a day at `DAILY_POST_TIME` (`Asia/Tokyo`) via `croner` and posts a newly uploaded VOCALOID track to all registered channels.
- **Duplicate Avoidance History**: Saves posted video IDs in `data/history.json` (up to `HISTORY_LIMIT`) and prioritizes unseen tracks when selecting.
- **HTML Entity Decoding**: Automatically decodes HTML entities (such as `&amp;` and `&quot;`) in Niconico video titles via `he`.
- **Slash Commands**: Supports `/register` for channel subscription management and `/pick` for on-demand song sharing.
- **Debug Notifications**: Optionally sends startup notices, broadcast summaries, and error alerts to `DEBUG_CHANNEL_ID`.

## Slash Commands

| Command       | Context / Permission            | Description                                                                                     |
| :------------ | :------------------------------ | :---------------------------------------------------------------------------------------------- |
| `/register`   | Guild only, **Manage Channels** | Registers the current channel for daily broadcasts, or unregisters it if already registered.    |
| `/pick`       | Guild / DM, Everyone            | Immediately fetches and posts one random VOCALOID track from the previous day (JST).            |
| `/test-admin` | Guild only, **Administrator**   | Replies only to the invoking user (ephemeral) with a test post without updating `history.json`. |

## Discord Bot Setup

1. Create an application and Bot in the [Discord Developer Portal](https://discord.com/developers/applications).
2. Under **Bot**, copy your Bot Token. No Privileged Gateway Intents are required (this bot only uses `GatewayIntentBits.Guilds`).
3. Under **OAuth2 > URL Generator**, select the following scopes and permissions to invite the bot to your server:
   - **Scopes**: `bot`, `applications.commands`
   - **Bot Permissions**: `View Channels`, `Send Messages`, `Embed Links`

## Environment Variables

Copy `.env.example` to `.env` and configure the required values.

| Variable              | Required | Default                | Description                                                                       |
| :-------------------- | :------- | :--------------------- | :-------------------------------------------------------------------------------- |
| `TOKEN`               | Yes      | -                      | Discord Bot token                                                                 |
| `DEBUG_CHANNEL_ID`    | No       | Unset                  | Channel ID (Snowflake) for startup notices, broadcast summaries, and error alerts |
| `DAILY_POST_TIME`     | No       | `21:00`                | Daily broadcast time in JST (`HH:MM`, 24-hour format)                             |
| `SEARCH_TAG`          | No       | `vocaloidオリジナル曲` | Exact tag query for the Niconico Snapshot Search API v2                           |
| `DATA_DIR`            | No       | `data`                 | Directory path for `channels.json` and `history.json`                             |
| `HISTORY_LIMIT`       | No       | `1000`                 | Maximum number of video IDs retained in `history.json`                            |
| `API_TIMEOUT_SECONDS` | No       | `10.0`                 | HTTP request timeout in seconds for the Niconico API                              |
| `LOG_LEVEL`           | No       | `INFO`                 | Log level (`DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL`)                       |

## Quick Start

### 1. Docker Compose (Recommended)

```bash
cp .env.example .env
# Edit .env and set TOKEN
mkdir -p data

# Build and start in background
docker compose up -d --build

# If your host UID/GID is not 1000, pass them explicitly to match ./data permissions
UID=$(id -u) GID=$(id -g) docker compose up -d --build

# Follow logs
docker compose logs -f
```

### 2. Local Execution (Node.js 24+)

```bash
npm ci
cp .env.example .env
# Edit .env and set TOKEN

# Development mode (auto-reload via tsx)
npm run dev

# Production build and run
npm run build
npm start
```

## Data Persistence & Fault Tolerance

- **Atomic Writes**: `data/channels.json` and `data/history.json` are written to a temporary file, synced with `fsync`, and atomically replaced via `rename`.
- **Python Version Compatibility**: `JsonStore` preserves 64-bit Discord Snowflake precision even when reading legacy numeric `channels.json` arrays created by the previous Python implementation.
- **Corrupted File Recovery**: If a JSON file is corrupted or malformed, it is moved to `*.corrupted` and the bot recovers cleanly with an empty list.
- **Scheduled Error Suppression**: If fetching from Niconico fails during a daily scheduled run, the error is logged and sent only to `DEBUG_CHANNEL_ID` without spamming registered channels.

## Development & Testing

```bash
npm run lint       # Run Biome lint and formatting checks
npm run lint:fix   # Auto-fix Biome lint and formatting issues
npm run typecheck  # Type-check src/ and tests/ with TypeScript
npm test           # Run Vitest unit tests
npm run build      # Compile src/ to dist/
npm run pick:cli   # Test Niconico API fetch & song selection locally
```

## Project Structure

```text
.
├── src/
│   ├── bot.ts         # Discord client, slash commands, and Cron scheduler
│   ├── config.ts      # Environment variable loading and validation
│   ├── dispatcher.ts  # Per-channel broadcast and debug notice orchestration
│   ├── logger.ts      # Structured JST console logger
│   ├── main.ts        # Entry point and graceful shutdown (SIGINT/SIGTERM)
│   └── nicovideo.ts   # Niconico Snapshot Search API v2 client and song selection
├── tests/             # Vitest unit test suites
├── Dockerfile         # Multi-stage build on node:24-slim (non-root user)
├── docker-compose.yml
├── biome.json
├── tsconfig.json
└── vitest.config.ts
```

## Troubleshooting

- **`PermissionError` / `EACCES` on `./data` in Docker**: Ensure `./data` exists and rebuild with `UID=$(id -u) GID=$(id -g) docker compose up -d --build`.
- **Slash commands do not appear**: Verify the bot was invited with the `applications.commands` scope. Global command propagation can also take a few minutes after startup.
- **No songs found (`昨日は対象のボカロ新曲が見つかりませんでした。`)**: Check `SEARCH_TAG` in `.env`. The Niconico Snapshot Search API uses `tagsExact`, so the tag must match exactly.
