/**
 * ニコニコ動画スナップショット検索 API v2 の非同期クライアントおよび選曲ロジック。
 */

import { pathToFileURL } from "node:url";
import { decode as decodeHtmlEntities } from "he";
import { createLogger } from "./logger.js";
import { JsonStore } from "./storage.js";

const logger = createLogger("nicovideo");

export const DEFAULT_API_URL =
  "https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search";
export const DEFAULT_LIMIT = 100;
export const RETRYABLE_STATUS_CODES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
const USER_AGENT = "VocaloidPicker/3.0";

const jstDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export interface VideoItem {
  readonly contentId: string;
  readonly title: string;
  readonly thumbnailUrl?: string;
  readonly lengthSeconds?: number;
  readonly startTime?: string;
  readonly tags?: readonly string[];
}

export interface PickResult {
  readonly message: string;
  readonly video: VideoItem | null;
  readonly isError: boolean;
  readonly statusCode: number | null;
}

export type FetchFn = typeof fetch;

export interface FetchVideosOptions {
  readonly searchTag: string;
  readonly url?: string;
  readonly timeoutSeconds?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly limit?: number;
  readonly now?: Date;
  readonly fetchImpl?: FetchFn;
}

export interface PickSongOptions {
  readonly searchTag: string;
  readonly url?: string;
  readonly timeoutSeconds?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly now?: Date;
  readonly rng?: () => number;
  readonly fetchImpl?: FetchFn;
  readonly saveHistory?: boolean;
}

function formatUtcDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * JST 基準で「前日 00:00:00〜当日 00:00:00」の ISO8601 範囲を返す。
 */
export function getTargetDateRange(now: Date = new Date()): readonly [string, string] {
  const todayStr = jstDateFormatter.format(now);
  const parts = todayStr.split("-");
  const year = Number.parseInt(parts[0] ?? "1970", 10);
  const month = Number.parseInt(parts[1] ?? "1", 10);
  const day = Number.parseInt(parts[2] ?? "1", 10);

  const todayUtcMidnight = new Date(Date.UTC(year, month - 1, day));
  const yesterdayUtcMidnight = new Date(todayUtcMidnight.getTime() - 86_400_000);
  const yesterdayStr = formatUtcDate(yesterdayUtcMidnight);

  return [`${yesterdayStr}T00:00:00+09:00`, `${todayStr}T00:00:00+09:00`];
}

/**
 * ニコニコ動画スナップショット検索 API のクエリパラメータを構築する。
 */
export function buildSearchParams(
  searchTag: string,
  now: Date = new Date(),
  limit: number = DEFAULT_LIMIT,
): URLSearchParams {
  const [startIso, endIso] = getTargetDateRange(now);
  return new URLSearchParams({
    q: searchTag,
    targets: "tagsExact",
    fields: "contentId,title,thumbnailUrl,lengthSeconds,startTime,tags",
    "filters[startTime][gte]": startIso,
    "filters[startTime][lt]": endIso,
    _sort: "startTime",
    _limit: String(limit),
    _context: "vocaloid_everyday",
  });
}

function parseTagList(rawTags: unknown): string[] | undefined {
  if (typeof rawTags !== "string" || !rawTags.trim()) {
    return undefined;
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of rawTags.trim().split(/\s+/)) {
    const decoded = decodeHtmlEntities(part).trim();
    if (decoded && !seen.has(decoded)) {
      seen.add(decoded);
      tags.push(decoded);
    }
  }
  return tags.length > 0 ? tags : undefined;
}

/**
 * API レスポンス JSON から有効な動画アイテム一覧を抽出し、HTML エンティティをデコードする。
 */
export function parseVideoItems(payload: unknown): VideoItem[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const rawData = (payload as Record<string, unknown>).data;
  if (!Array.isArray(rawData)) {
    return [];
  }

  const items: VideoItem[] = [];
  for (const entry of rawData) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const contentId = record.contentId;
    const title = record.title;
    if (typeof contentId === "string" && contentId.trim() && typeof title === "string") {
      const decodedTitle = decodeHtmlEntities(title).trim();
      if (!decodedTitle) {
        continue;
      }

      const rawThumb = record.thumbnailUrl;
      const thumbnailUrl =
        typeof rawThumb === "string" && /^https:\/\//.test(rawThumb.trim())
          ? rawThumb.trim()
          : undefined;

      const rawLength = record.lengthSeconds;
      const lengthSeconds =
        typeof rawLength === "number" && Number.isFinite(rawLength) && rawLength >= 0
          ? Math.floor(rawLength)
          : undefined;

      const rawStart = record.startTime;
      const startTime =
        typeof rawStart === "string" && Number.isFinite(Date.parse(rawStart))
          ? rawStart.trim()
          : undefined;

      const tags = parseTagList(record.tags);

      items.push({
        contentId: contentId.trim(),
        title: decodedTitle,
        ...(thumbnailUrl !== undefined ? { thumbnailUrl } : {}),
        ...(lengthSeconds !== undefined ? { lengthSeconds } : {}),
        ...(startTime !== undefined ? { startTime } : {}),
        ...(tags !== undefined ? { tags } : {}),
      });
    }
  }
  return items;
}

/**
 * 履歴にない未紹介曲を優先してランダムに1曲選ぶ。全件既出なら全体から選ぶ。
 */
export function selectVideo(
  items: readonly VideoItem[],
  history: readonly string[],
  rng: () => number = Math.random,
): VideoItem | null {
  if (items.length === 0) {
    return null;
  }

  const historySet = new Set(history);
  const unseen = items.filter((item) => !historySet.has(item.contentId));
  const pool = unseen.length > 0 ? unseen : items;
  const index = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
  return pool[index] ?? null;
}

/**
 * ニコニコ動画の視聴 URL を生成する。
 */
export function getVideoWatchUrl(contentId: string): string {
  return `https://www.nicovideo.jp/watch/${contentId}`;
}

/**
 * Discord 送信用の紹介メッセージを組み立てる。
 */
export function formatVideoMessage(video: VideoItem): string {
  return `今日の新着ボカロ曲だよ！\n\n${video.title}\n${getVideoWatchUrl(video.contentId)}`;
}

/**
 * API ステータスコードに応じた日本語エラーメッセージを返す。
 */
export function formatErrorMessage(statusCode: number | null): string {
  if (statusCode === null) {
    return "エラー：通信に失敗しました。";
  }
  if (statusCode === 400) {
    return "エラー：パラメータが不正です。";
  }
  if (statusCode === 500) {
    return "エラー：検索サーバに異常が発生しています。";
  }
  if (statusCode === 503) {
    return "エラー：サービスがメンテナンス中です。";
  }
  return `エラー： HTTPステータスコード${statusCode}`;
}

function extractMetaStatus(payload: unknown, fallbackStatus: number): number {
  if (typeof payload === "object" && payload !== null) {
    const meta = (payload as Record<string, unknown>).meta;
    if (typeof meta === "object" && meta !== null) {
      const metaStatus = (meta as Record<string, unknown>).status;
      if (typeof metaStatus === "number" && Number.isInteger(metaStatus)) {
        return metaStatus;
      }
    }
  }
  return fallbackStatus;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 前日の新着動画を非同期で取得し、ステータスコードと動画一覧を返す。
 */
export async function fetchYesterdayVideos(
  options: FetchVideosOptions,
): Promise<{ readonly statusCode: number | null; readonly items: VideoItem[] }> {
  const {
    searchTag,
    url = DEFAULT_API_URL,
    timeoutSeconds = 10.0,
    maxRetries = 2,
    retryBaseDelayMs = 1000,
    limit = DEFAULT_LIMIT,
    now = new Date(),
    fetchImpl = globalThis.fetch,
  } = options;

  const params = buildSearchParams(searchTag, now, limit);
  const requestUrl = `${url}?${params.toString()}`;
  const timeoutMs = Math.max(1, Math.round(timeoutSeconds * 1000));

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetchImpl(requestUrl, {
        method: "GET",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      const httpStatus = response.status;
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error: unknown) {
        logger.warn(
          `Failed to parse Niconico API JSON response: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (RETRYABLE_STATUS_CODES.has(httpStatus) && attempt < maxRetries) {
          await sleep(retryBaseDelayMs * 2 ** attempt);
          continue;
        }
        return {
          statusCode: httpStatus !== 200 ? httpStatus : null,
          items: [],
        };
      }

      const effectiveStatus = extractMetaStatus(payload, httpStatus);
      if (effectiveStatus === 200) {
        const items = parseVideoItems(payload);
        logger.info(`Fetched ${items.length} videos from Niconico API.`);
        return { statusCode: 200, items };
      }

      if (RETRYABLE_STATUS_CODES.has(effectiveStatus) && attempt < maxRetries) {
        const delayMs = retryBaseDelayMs * 2 ** attempt;
        logger.warn(
          `Niconico API returned retryable status ${effectiveStatus}. Retrying in ${delayMs}ms (${attempt + 1}/${maxRetries}).`,
        );
        await sleep(delayMs);
        continue;
      }

      logger.error(`Niconico API returned error status: ${effectiveStatus}`);
      return { statusCode: effectiveStatus, items: [] };
    } catch (error: unknown) {
      if (attempt < maxRetries) {
        const delayMs = retryBaseDelayMs * 2 ** attempt;
        logger.warn(
          `Niconico API request error (${error instanceof Error ? error.message : String(error)}). Retrying in ${delayMs}ms (${attempt + 1}/${maxRetries}).`,
        );
        await sleep(delayMs);
        continue;
      }
      logger.error(
        `Niconico API request failed after maximum retries: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { statusCode: null, items: [] };
    }
  }

  return { statusCode: null, items: [] };
}

/**
 * ニコニコ動画サムネイル CDN URL の高解像度版 (.L) が利用可能であれば解決して返す。
 */
export async function resolveBestThumbnailUrl(
  thumbnailUrl: string,
  options: { readonly fetchImpl?: FetchFn; readonly timeoutSeconds?: number } = {},
): Promise<string> {
  if (
    thumbnailUrl.endsWith(".L") ||
    !/^https:\/\/nicovideo\.cdn\.nimg\.jp\/thumbnails\//.test(thumbnailUrl)
  ) {
    return thumbnailUrl;
  }

  const { fetchImpl = globalThis.fetch, timeoutSeconds = 3.0 } = options;
  const largeUrl = `${thumbnailUrl}.L`;
  const timeoutMs = Math.max(1, Math.min(Math.round(timeoutSeconds * 1000), 3000));

  try {
    const response = await fetchImpl(largeUrl, {
      method: "HEAD",
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok ? largeUrl : thumbnailUrl;
  } catch {
    return thumbnailUrl;
  }
}

/**
 * 動画一覧を取得し、未紹介曲から1曲選んでメッセージと履歴を更新する。
 */
export async function pickSongMessage(
  store: JsonStore,
  options: PickSongOptions,
): Promise<PickResult> {
  const {
    searchTag,
    url,
    timeoutSeconds,
    maxRetries,
    retryBaseDelayMs,
    now,
    rng,
    fetchImpl,
    saveHistory = true,
  } = options;

  const { statusCode, items } = await fetchYesterdayVideos({
    searchTag,
    ...(url !== undefined ? { url } : {}),
    ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryBaseDelayMs !== undefined ? { retryBaseDelayMs } : {}),
    ...(now !== undefined ? { now } : {}),
    ...(fetchImpl !== undefined ? { fetchImpl } : {}),
  });

  if (statusCode !== 200) {
    return {
      message: formatErrorMessage(statusCode),
      video: null,
      isError: true,
      statusCode,
    };
  }

  if (items.length === 0) {
    return {
      message: "昨日は対象のボカロ新曲が見つかりませんでした。",
      video: null,
      isError: false,
      statusCode: 200,
    };
  }

  const history = await store.loadHistory();
  const selected = selectVideo(items, history, rng);
  if (selected === null) {
    return {
      message: "昨日は対象のボカロ新曲が見つかりませんでした。",
      video: null,
      isError: false,
      statusCode: 200,
    };
  }

  const finalThumbnailUrl =
    selected.thumbnailUrl !== undefined
      ? await resolveBestThumbnailUrl(selected.thumbnailUrl, {
          ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
          ...(fetchImpl !== undefined ? { fetchImpl } : {}),
        })
      : undefined;

  const finalVideo: VideoItem =
    finalThumbnailUrl !== undefined ? { ...selected, thumbnailUrl: finalThumbnailUrl } : selected;

  if (saveHistory) {
    await store.addHistory(finalVideo.contentId);
  }
  return {
    message: formatVideoMessage(finalVideo),
    video: finalVideo,
    isError: false,
    statusCode: 200,
  };
}

async function cliMain(): Promise<void> {
  const store = new JsonStore("data");
  const result = await pickSongMessage(store, {
    searchTag: "vocaloidオリジナル曲",
  });
  console.log(result.message);
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entryHref) {
  void cliMain();
}
