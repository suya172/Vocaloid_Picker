import { describe, expect, it } from "vitest";
import {
  buildPickResultEmbed,
  buildRegisterResultEmbed,
  buildSongEmbed,
  COLOR_ERROR,
  COLOR_INFO,
  COLOR_MIKU,
  formatDuration,
  formatTagBadges,
  truncateText,
} from "../src/message.js";
import type { PickResult, VideoItem } from "../src/nicovideo.js";

describe("message helpers", () => {
  it("formatDuration が秒数を M:SS / H:MM:SS に整形する", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(59)).toBe("0:59");
    expect(formatDuration(124)).toBe("2:04");
    expect(formatDuration(3665)).toBe("1:01:05");
    expect(formatDuration(-5)).toBe("0:00");
  });

  it("formatTagBadges が最大 5 件のタグバッジと +N 表記を組み立てる", () => {
    expect(formatTagBadges([])).toBe("");
    expect(formatTagBadges(["VOCALOID", "初音ミク"])).toBe("`VOCALOID` `初音ミク`");
    expect(formatTagBadges(["a", "b", "c", "d", "e", "f", "g"])).toBe("`a` `b` `c` `d` `e` +2");
    expect(formatTagBadges(["foo`bar"])).toBe("`foo'bar`");
  });

  it("truncateText が上限超過時に省略記号を付与する", () => {
    expect(truncateText("abc", 5)).toBe("abc");
    expect(truncateText("abcdef", 5)).toBe("abcd…");
  });

  it("buildSongEmbed がコンパクトな楽曲紹介 Embed を構築する", () => {
    const video: VideoItem = {
      contentId: "sm47143013",
      title: "【初音ミク】ハレーション",
      thumbnailUrl: "https://nicovideo.cdn.nimg.jp/thumbnails/47143013/47143013.28407024",
      lengthSeconds: 210,
      startTime: "2026-12-10T03:57:44+09:00",
      tags: [
        "音楽",
        "VOCALOID",
        "初音ミク",
        "vocaloidオリジナル曲",
        "ボーカロイド",
        "ミクオリジナル曲",
      ],
    };

    const json = buildSongEmbed(video).toJSON();
    expect(json.color).toBe(COLOR_MIKU);
    expect(json.author?.name).toBe("🎵 今日の新着ボカロ曲");
    expect(json.title).toBe("【初音ミク】ハレーション");
    expect(json.url).toBe("https://www.nicovideo.jp/watch/sm47143013");
    expect(json.image?.url).toBe(video.thumbnailUrl);
    expect(json.description).toBe(
      "⏱️ 3:30\n`音楽` `VOCALOID` `初音ミク` `vocaloidオリジナル曲` `ボーカロイド` +1",
    );
    expect(json.footer?.text).toBe("Niconico • sm47143013");
    expect(json.timestamp).toBe("2026-12-09T18:57:44.000Z");
  });

  it("buildSongEmbed がオプショナル項目なしや 256 文字超タイトルでも安全に生成する", () => {
    const longTitle = "あ".repeat(300);
    const json = buildSongEmbed({ contentId: "sm1", title: longTitle }).toJSON();

    expect(json.title?.length).toBe(256);
    expect(json.title?.endsWith("…")).toBe(true);
    expect(json.image).toBeUndefined();
    expect(json.description).toBeUndefined();
    expect(json.timestamp).toBeUndefined();
  });

  it("buildPickResultEmbed が 0 件時とエラー時の Embed を生成する", () => {
    const emptyResult: PickResult = {
      message: "昨日は対象のボカロ新曲が見つかりませんでした。",
      video: null,
      isError: false,
      statusCode: 200,
    };
    const emptyJson = buildPickResultEmbed(emptyResult).toJSON();
    expect(emptyJson.color).toBe(COLOR_INFO);
    expect(emptyJson.title).toBe("🎵 今日の新着ボカロ曲");
    expect(emptyJson.description).toBe(emptyResult.message);

    const errorResult: PickResult = {
      message: "エラー：通信に失敗しました。",
      video: null,
      isError: true,
      statusCode: null,
    };
    const errorJson = buildPickResultEmbed(errorResult).toJSON();
    expect(errorJson.color).toBe(COLOR_ERROR);
    expect(errorJson.title).toBe("⚠️ 取得エラー");
    expect(errorJson.description).toBe(errorResult.message);
  });

  it("buildRegisterResultEmbed が登録・解除 Embed を生成する", () => {
    const addedJson = buildRegisterResultEmbed("555", "vocaloid", true).toJSON();
    expect(addedJson.color).toBe(COLOR_MIKU);
    expect(addedJson.title).toBe("✅ チャンネルを登録しました");
    expect(addedJson.description).toContain("<#555>");

    const removedJson = buildRegisterResultEmbed("555", "vocaloid", false).toJSON();
    expect(removedJson.color).toBe(COLOR_INFO);
    expect(removedJson.title).toBe("🔕 チャンネルの登録を解除しました");
    expect(removedJson.description).toContain("<#555>");
  });
});
