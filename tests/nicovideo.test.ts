import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSearchParams,
  DEFAULT_LIMIT,
  fetchYesterdayVideos,
  formatErrorMessage,
  getTargetDateRange,
  parseVideoItems,
  pickSongMessage,
  resolveBestThumbnailUrl,
  selectVideo,
  type VideoItem,
} from "../src/nicovideo.js";
import { JsonStore } from "../src/storage.js";

describe("nicovideo", () => {
  const tempDirs: string[] = [];

  async function createStore(): Promise<JsonStore> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "voca-nico-"));
    tempDirs.push(dir);
    return new JsonStore(dir);
  }

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tempDirs.length = 0;
  });

  it("UTC 16:00（JST 翌日 01:00）や月跨ぎでも JST 基準の前日範囲を返す", () => {
    const utcTime = new Date("2026-05-01T16:00:00.000Z");
    expect(getTargetDateRange(utcTime)).toEqual([
      "2026-05-01T00:00:00+09:00",
      "2026-05-02T00:00:00+09:00",
    ]);

    const monthBoundary = new Date("2026-03-01T00:00:00+09:00");
    expect(getTargetDateRange(monthBoundary)).toEqual([
      "2026-02-28T00:00:00+09:00",
      "2026-03-01T00:00:00+09:00",
    ]);
  });

  it("検索パラメータに _limit=100 と拡張 fields が含まれる", () => {
    const params = buildSearchParams("vocaloidオリジナル曲");
    expect(params.get("q")).toBe("vocaloidオリジナル曲");
    expect(params.get("targets")).toBe("tagsExact");
    expect(params.get("fields")).toBe("contentId,title,thumbnailUrl,lengthSeconds,startTime,tags");
    expect(params.get("_limit")).toBe(String(DEFAULT_LIMIT));
    expect(params.get("_limit")).toBe("100");
  });

  it("parseVideoItems がタイトル・タグの HTML エンティティをデコードしメタデータを抽出する", () => {
    const payload = {
      data: [
        {
          contentId: "ss47115779",
          title: "Weary / 花隈千冬 &amp; 初音ミク &quot;Test&quot; &#39;ok&#39; &lt;Short&gt;",
          thumbnailUrl: "https://nicovideo.cdn.nimg.jp/thumbnails/47115779/47115779.1234",
          lengthSeconds: 185,
          startTime: "2026-12-02T12:00:00+09:00",
          tags: "VOCALOID 花隈千冬&amp;初音ミク VOCALOID",
        },
        {
          contentId: "sm2",
          title: "HTTPサムネ除外",
          thumbnailUrl: "http://insecure.example.com/thumb.jpg",
          lengthSeconds: -1,
          startTime: "invalid-date",
        },
      ],
    };

    expect(parseVideoItems(payload)).toEqual([
      {
        contentId: "ss47115779",
        title: `Weary / 花隈千冬 & 初音ミク "Test" 'ok' <Short>`,
        thumbnailUrl: "https://nicovideo.cdn.nimg.jp/thumbnails/47115779/47115779.1234",
        lengthSeconds: 185,
        startTime: "2026-12-02T12:00:00+09:00",
        tags: ["VOCALOID", "花隈千冬&初音ミク"],
      },
      {
        contentId: "sm2",
        title: "HTTPサムネ除外",
      },
    ]);
  });

  it("selectVideo が未紹介曲を優先し、全件既出時は全体から選ぶ", () => {
    const items: VideoItem[] = [
      { contentId: "sm1", title: "曲1" },
      { contentId: "sm2", title: "曲2" },
    ];

    expect(selectVideo(items, ["sm1"], () => 0)).toEqual({ contentId: "sm2", title: "曲2" });
    expect(selectVideo(items, ["sm1", "sm2"], () => 0.1)).toEqual({
      contentId: "sm1",
      title: "曲1",
    });
    expect(selectVideo([], [])).toBeNull();
  });

  it("pickSongMessage が HTTP 200 でメッセージ生成と履歴保存を行う", async () => {
    const store = await createStore();
    await store.addHistory("sm10");

    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          meta: { status: 200 },
          data: [
            { contentId: "sm10", title: "既出曲" },
            { contentId: "sm20", title: "新着ボカロ曲 &amp; feat. ミク" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const result = await pickSongMessage(store, {
      searchTag: "vocaloidオリジナル曲",
      fetchImpl: fetchMock,
      rng: () => 0,
    });

    expect(result.isError).toBe(false);
    expect(result.statusCode).toBe(200);
    expect(result.video).toEqual({
      contentId: "sm20",
      title: "新着ボカロ曲 & feat. ミク",
    });
    expect(result.message).toBe(
      "今日の新着ボカロ曲だよ！\n\n新着ボカロ曲 & feat. ミク\nhttps://www.nicovideo.jp/watch/sm20",
    );
    expect(await store.loadHistory()).toEqual(["sm10", "sm20"]);
  });

  it("saveHistory=false の場合はメッセージを生成しつつ履歴を更新しない", async () => {
    const store = await createStore();
    await store.addHistory("sm10");

    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          meta: { status: 200 },
          data: [{ contentId: "sm20", title: "テスト曲" }],
        }),
        { status: 200 },
      );

    const result = await pickSongMessage(store, {
      searchTag: "vocaloidオリジナル曲",
      fetchImpl: fetchMock,
      saveHistory: false,
    });

    expect(result.isError).toBe(false);
    expect(result.message).toBe(
      "今日の新着ボカロ曲だよ！\n\nテスト曲\nhttps://www.nicovideo.jp/watch/sm20",
    );
    expect(await store.loadHistory()).toEqual(["sm10"]);
  });

  it("検索結果が 0 件のときにエラーではなく案内メッセージを返す", async () => {
    const store = await createStore();
    const fetchMock: typeof fetch = async () =>
      new Response(JSON.stringify({ meta: { status: 200 }, data: [] }), { status: 200 });

    const result = await pickSongMessage(store, {
      searchTag: "vocaloidオリジナル曲",
      fetchImpl: fetchMock,
    });

    expect(result.isError).toBe(false);
    expect(result.video).toBeNull();
    expect(result.statusCode).toBe(200);
    expect(result.message).toContain("見つかりませんでした");
  });

  it("503 やネットワークエラーからリトライして成功できる", async () => {
    let callCount = 0;
    const fetchMock: typeof fetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(JSON.stringify({ meta: { status: 503 } }), { status: 503 });
      }
      if (callCount === 2) {
        throw new Error("temporary network error");
      }
      return new Response(
        JSON.stringify({
          meta: { status: 200 },
          data: [{ contentId: "sm99", title: "回復曲" }],
        }),
        { status: 200 },
      );
    };

    const result = await fetchYesterdayVideos({
      searchTag: "vocaloidオリジナル曲",
      maxRetries: 2,
      retryBaseDelayMs: 0,
      fetchImpl: fetchMock,
    });

    expect(callCount).toBe(3);
    expect(result.statusCode).toBe(200);
    expect(result.items).toEqual([{ contentId: "sm99", title: "回復曲" }]);
  });

  it("リトライ上限超過時に通信エラーを返す", async () => {
    const store = await createStore();
    const fetchMock: typeof fetch = async () => {
      throw new DOMException("Aborted", "TimeoutError");
    };

    const result = await pickSongMessage(store, {
      searchTag: "vocaloidオリジナル曲",
      maxRetries: 1,
      retryBaseDelayMs: 0,
      fetchImpl: fetchMock,
    });

    expect(result.isError).toBe(true);
    expect(result.statusCode).toBeNull();
    expect(result.message).toBe("エラー：通信に失敗しました。");
  });

  it("各 HTTP ステータスコードに対応するエラー文言を返す", () => {
    expect(formatErrorMessage(null)).toBe("エラー：通信に失敗しました。");
    expect(formatErrorMessage(400)).toBe("エラー：パラメータが不正です。");
    expect(formatErrorMessage(500)).toBe("エラー：検索サーバに異常が発生しています。");
    expect(formatErrorMessage(503)).toBe("エラー：サービスがメンテナンス中です。");
    expect(formatErrorMessage(404)).toBe("エラー： HTTPステータスコード404");
  });

  it("resolveBestThumbnailUrl が .L 高解像度版を解決し、失敗時は元 URL へフォールバックする", async () => {
    const baseThumb = "https://nicovideo.cdn.nimg.jp/thumbnails/47143052/47143052.54658874";

    const okFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    expect(await resolveBestThumbnailUrl(baseThumb, { fetchImpl: okFetch })).toBe(`${baseThumb}.L`);
    expect(okFetch).toHaveBeenCalledWith(
      `${baseThumb}.L`,
      expect.objectContaining({ method: "HEAD" }),
    );

    const notFoundFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
    expect(await resolveBestThumbnailUrl(baseThumb, { fetchImpl: notFoundFetch })).toBe(baseThumb);

    const errorFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("network error");
    });
    expect(await resolveBestThumbnailUrl(baseThumb, { fetchImpl: errorFetch })).toBe(baseThumb);

    const unusedFetch = vi.fn<typeof fetch>();
    expect(await resolveBestThumbnailUrl(`${baseThumb}.L`, { fetchImpl: unusedFetch })).toBe(
      `${baseThumb}.L`,
    );
    expect(
      await resolveBestThumbnailUrl("https://example.com/thumb.jpg", { fetchImpl: unusedFetch }),
    ).toBe("https://example.com/thumb.jpg");
    expect(unusedFetch).not.toHaveBeenCalled();
  });

  it("pickSongMessage がサムネイル URL ありの動画で .L 版へ自動解決する", async () => {
    const store = await createStore();
    const baseThumb = "https://nicovideo.cdn.nimg.jp/thumbnails/47143052/47143052.54658874";

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "HEAD") {
        expect(input).toBe(`${baseThumb}.L`);
        return new Response(null, { status: 200 });
      }
      return new Response(
        JSON.stringify({
          meta: { status: 200 },
          data: [{ contentId: "sm47143052", title: "テスト曲", thumbnailUrl: baseThumb }],
        }),
        { status: 200 },
      );
    });

    const result = await pickSongMessage(store, {
      searchTag: "vocaloidオリジナル曲",
      fetchImpl: fetchMock,
    });

    expect(result.video?.thumbnailUrl).toBe(`${baseThumb}.L`);
  });
});
