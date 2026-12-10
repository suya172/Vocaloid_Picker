/**
 * channels.json および history.json のアトミック JSON 永続化ストア。
 */

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { createLogger } from "./logger.js";

const logger = createLogger("storage");
const SNOWFLAKE_PATTERN = /^[1-9]\d{0,19}$/;

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

/**
 * Python 版から移行された数値配列の 64-bit Snowflake を精度劣化なく文字列化する JSON パース。
 */
function parseJsonWithLargeIntIds(rawText: string): unknown {
  return JSON.parse(rawText, (_key, value: unknown, context?: { source?: string }) => {
    if (
      typeof value === "number" &&
      context?.source !== undefined &&
      SNOWFLAKE_PATTERN.test(context.source)
    ) {
      return context.source;
    }
    return value;
  });
}

/**
 * channels.json と history.json を安全に読み書きする永続化クラス。
 */
export class JsonStore {
  public readonly channelsPath: string;
  public readonly historyPath: string;
  private readonly historyLimit: number;
  private writeQueue: Promise<void> = Promise.resolve();

  public constructor(dataDir: string, historyLimit = 1000) {
    if (!Number.isSafeInteger(historyLimit) || historyLimit <= 0) {
      throw new Error("historyLimit must be a positive integer.");
    }
    this.historyLimit = historyLimit;
    this.channelsPath = path.join(dataDir, "channels.json");
    this.historyPath = path.join(dataDir, "history.json");
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async atomicWriteJson(filePath: string, payload: Record<string, unknown>): Promise<void> {
    const dir = path.dirname(filePath);
    await mkdir(dir, { recursive: true });

    const baseName = path.basename(filePath);
    const suffix = randomBytes(6).toString("hex");
    const tmpPath = path.join(dir, `.${baseName}.${process.pid}.${suffix}.tmp`);

    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(tmpPath, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`, "utf-8");
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(tmpPath, filePath);
    } catch (error: unknown) {
      if (handle !== null) {
        try {
          await handle.close();
        } catch {
          // クローズ失敗時は後続の一時ファイル削除を優先する
        }
      }
      try {
        await unlink(tmpPath);
      } catch (unlinkError: unknown) {
        if (!isErrnoException(unlinkError) || unlinkError.code !== "ENOENT") {
          logger.warn(`Failed to remove temporary file: ${tmpPath}`);
        }
      }
      throw error;
    }
  }

  private async backupCorruptedFile(filePath: string): Promise<void> {
    const corruptedPath = `${filePath}.corrupted`;
    try {
      await rename(filePath, corruptedPath);
      logger.warn(`Backed up corrupted file: ${filePath} -> ${corruptedPath}`);
    } catch (error: unknown) {
      logger.warn(
        `Failed to back up corrupted file (${filePath}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async readJsonArray(
    filePath: string,
    key: string,
    preserveLargeInts = false,
  ): Promise<unknown[]> {
    let rawText: string;
    try {
      rawText = await readFile(filePath, "utf-8");
    } catch (error: unknown) {
      if (isErrnoException(error) && error.code === "ENOENT") {
        return [];
      }
      logger.warn(
        `Failed to read JSON file; recovering with empty data (${filePath}): ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.backupCorruptedFile(filePath);
      return [];
    }

    let parsed: unknown;
    try {
      parsed = preserveLargeInts ? parseJsonWithLargeIntIds(rawText) : JSON.parse(rawText);
    } catch (error: unknown) {
      logger.warn(
        `Failed to parse JSON file; recovering with empty data (${filePath}): ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.backupCorruptedFile(filePath);
      return [];
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      logger.warn(`Invalid JSON structure; recovering with empty data (${filePath}, key=${key})`);
      await this.backupCorruptedFile(filePath);
      return [];
    }

    const record = parsed as Record<string, unknown>;
    const list = record[key];
    if (!Array.isArray(list)) {
      logger.warn(`Invalid JSON structure; recovering with empty data (${filePath}, key=${key})`);
      await this.backupCorruptedFile(filePath);
      return [];
    }

    return list;
  }

  private async loadChannelsUnlocked(): Promise<string[]> {
    const rawItems = await this.readJsonArray(this.channelsPath, "channels", true);
    const result: string[] = [];
    const seen = new Set<string>();

    for (const item of rawItems) {
      const normalized = typeof item === "string" ? item.trim() : "";
      if (SNOWFLAKE_PATTERN.test(normalized) && !seen.has(normalized)) {
        seen.add(normalized);
        result.push(normalized);
      }
    }
    return result;
  }

  /**
   * 登録済みチャンネル ID の一覧を返す。
   */
  public loadChannels(): Promise<string[]> {
    return this.withLock(() => this.loadChannelsUnlocked());
  }

  /**
   * チャンネルを登録または解除し、登録された場合 true、解除された場合 false を返す。
   */
  public toggleChannel(channelId: string): Promise<boolean> {
    const normalized = channelId.trim();
    if (!SNOWFLAKE_PATTERN.test(normalized)) {
      return Promise.reject(new Error(`Invalid channel ID: ${channelId}`));
    }

    return this.withLock(async () => {
      const channels = await this.loadChannelsUnlocked();
      const index = channels.indexOf(normalized);
      let added: boolean;

      if (index >= 0) {
        channels.splice(index, 1);
        added = false;
      } else {
        channels.push(normalized);
        added = true;
      }

      await this.atomicWriteJson(this.channelsPath, { channels });
      return added;
    });
  }

  private async loadHistoryUnlocked(): Promise<string[]> {
    const rawItems = await this.readJsonArray(this.historyPath, "history", false);
    const result: string[] = [];
    const seen = new Set<string>();

    for (const item of rawItems) {
      if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result;
  }

  /**
   * 紹介済み動画 ID の履歴一覧を返す。
   */
  public loadHistory(): Promise<string[]> {
    return this.withLock(() => this.loadHistoryUnlocked());
  }

  /**
   * 動画 ID を履歴末尾に追加（重複時は最新位置へ移動）し、上限超過分を切り詰める。
   */
  public addHistory(contentId: string): Promise<string[]> {
    if (!contentId) {
      return this.loadHistory();
    }

    return this.withLock(async () => {
      const history = await this.loadHistoryUnlocked();
      const existingIndex = history.indexOf(contentId);
      if (existingIndex >= 0) {
        history.splice(existingIndex, 1);
      }
      history.push(contentId);

      const trimmed =
        history.length > this.historyLimit
          ? history.slice(history.length - this.historyLimit)
          : history;

      await this.atomicWriteJson(this.historyPath, { history: trimmed });
      return [...trimmed];
    });
  }
}
