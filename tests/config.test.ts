import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, loadSettings } from "../src/config.js";

describe("loadSettings", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tempDirs.length = 0;
  });

  it("必須環境変数のみでデフォルト値が適用される", () => {
    const settings = loadSettings({ TOKEN: "test-token" }, { loadEnvFile: false });

    expect(settings.token).toBe("test-token");
    expect(settings.debugChannelId).toBeNull();
    expect(settings.dailyPostTime).toEqual({ hour: 21, minute: 0 });
    expect(settings.searchTag).toBe("vocaloidオリジナル曲");
    expect(settings.dataDir).toBe("data");
    expect(settings.historyLimit).toBe(1000);
    expect(settings.apiTimeoutSeconds).toBe(10.0);
    expect(settings.logLevel).toBe("INFO");
  });

  it("すべてのカスタム設定値と 19 桁 Snowflake を正しく読み込む", () => {
    const settings = loadSettings(
      {
        TOKEN: "  my-token  ",
        DEBUG_CHANNEL_ID: "1234567890123456789",
        DAILY_POST_TIME: "08:30",
        SEARCH_TAG: "初音ミク",
        DATA_DIR: "/tmp/voca_data",
        HISTORY_LIMIT: "50",
        API_TIMEOUT_SECONDS: "5.5",
        LOG_LEVEL: "debug",
      },
      { loadEnvFile: false },
    );

    expect(settings.token).toBe("my-token");
    expect(settings.debugChannelId).toBe("1234567890123456789");
    expect(settings.dailyPostTime).toEqual({ hour: 8, minute: 30 });
    expect(settings.searchTag).toBe("初音ミク");
    expect(settings.dataDir).toBe("/tmp/voca_data");
    expect(settings.historyLimit).toBe(50);
    expect(settings.apiTimeoutSeconds).toBe(5.5);
    expect(settings.logLevel).toBe("DEBUG");
  });

  it.each(["", "   "])("TOKEN が空または空白のみの場合は ConfigError になる (%j)", (token) => {
    expect(() => loadSettings({ TOKEN: token }, { loadEnvFile: false })).toThrowError(ConfigError);
  });

  it.each(["abc", "0", "-10", "123456789012345678901"])(
    "DEBUG_CHANNEL_ID が不正な場合は ConfigError になる (%s)",
    (debugId) => {
      expect(() =>
        loadSettings({ TOKEN: "ok", DEBUG_CHANNEL_ID: debugId }, { loadEnvFile: false }),
      ).toThrowError(ConfigError);
    },
  );

  it.each(["25:00", "12:60", "9:00", "2100", "abc"])(
    "DAILY_POST_TIME が不正な場合は ConfigError になる (%s)",
    (postTime) => {
      expect(() =>
        loadSettings({ TOKEN: "ok", DAILY_POST_TIME: postTime }, { loadEnvFile: false }),
      ).toThrowError(ConfigError);
    },
  );

  it.each([
    ["HISTORY_LIMIT", "0"],
    ["HISTORY_LIMIT", "abc"],
    ["API_TIMEOUT_SECONDS", "0"],
    ["API_TIMEOUT_SECONDS", "-1.5"],
    ["API_TIMEOUT_SECONDS", "NaN"],
    ["SEARCH_TAG", "   "],
    ["DATA_DIR", "   "],
    ["LOG_LEVEL", "TRACE"],
  ])("不正なオプション環境変数 %s=%s で ConfigError になる", (key, value) => {
    expect(() => loadSettings({ TOKEN: "ok", [key]: value }, { loadEnvFile: false })).toThrowError(
      ConfigError,
    );
  });

  it("process.loadEnvFile で .env ファイルから読み込める", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "voca-env-"));
    tempDirs.push(dir);
    const envPath = path.join(dir, ".env");
    await writeFile(envPath, "TOKEN=env-file-token\nDAILY_POST_TIME=22:15\n", "utf-8");

    const originalToken = process.env.TOKEN;
    const originalTime = process.env.DAILY_POST_TIME;
    delete process.env.TOKEN;
    delete process.env.DAILY_POST_TIME;

    try {
      const settings = loadSettings(undefined, { loadEnvFile: true, envFilePath: envPath });
      expect(settings.token).toBe("env-file-token");
      expect(settings.dailyPostTime).toEqual({ hour: 22, minute: 15 });
    } finally {
      if (originalToken === undefined) {
        delete process.env.TOKEN;
      } else {
        process.env.TOKEN = originalToken;
      }
      if (originalTime === undefined) {
        delete process.env.DAILY_POST_TIME;
      } else {
        process.env.DAILY_POST_TIME = originalTime;
      }
    }
  });
});
