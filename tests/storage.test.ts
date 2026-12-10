import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JsonStore } from "../src/storage.js";

describe("JsonStore", () => {
  const tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "voca-store-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tempDirs.length = 0;
  });

  it("初期状態（ファイルなし）で空配列を返す", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);

    expect(await store.loadChannels()).toEqual([]);
    expect(await store.loadHistory()).toEqual([]);
  });

  it("toggleChannel で登録・解除が永続化され、一時ファイルが残らない", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);

    expect(await store.toggleChannel("101")).toBe(true);
    expect(await store.toggleChannel("202")).toBe(true);
    expect(await store.loadChannels()).toEqual(["101", "202"]);

    const reloaded = new JsonStore(dir);
    expect(await reloaded.loadChannels()).toEqual(["101", "202"]);

    expect(await reloaded.toggleChannel("101")).toBe(false);
    expect(await reloaded.loadChannels()).toEqual(["202"]);

    const entries = await readdir(dir);
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("Python 版の数値配列 channels.json（19 桁 Snowflake）を精度劣化なく読み込む", async () => {
    const dir = await createTempDir();
    const largeId = "1234567890123456789";
    await writeFile(
      path.join(dir, "channels.json"),
      `{\n  "channels": [\n    ${largeId}\n  ]\n}\n`,
      "utf-8",
    );

    const store = new JsonStore(dir);
    const channels = await store.loadChannels();
    expect(channels).toEqual([largeId]);

    // 再保存後は文字列配列として保存される
    await store.toggleChannel("987654321098765432");
    const savedRaw = await readFile(path.join(dir, "channels.json"), "utf-8");
    expect(JSON.parse(savedRaw)).toEqual({
      channels: [largeId, "987654321098765432"],
    });
  });

  it("addHistory で重複を最新位置へ移動し、historyLimit 超過分を切り詰める", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir, 3);

    await store.addHistory("sm1");
    await store.addHistory("sm2");
    await store.addHistory("sm3");
    expect(await store.loadHistory()).toEqual(["sm1", "sm2", "sm3"]);

    await store.addHistory("sm1");
    expect(await store.loadHistory()).toEqual(["sm2", "sm3", "sm1"]);

    await store.addHistory("sm4");
    expect(await store.loadHistory()).toEqual(["sm3", "sm1", "sm4"]);
  });

  it("破損した JSON ファイルを .corrupted へ退避し安全に復旧する", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "channels.json"), "{broken json", "utf-8");
    await writeFile(
      path.join(dir, "history.json"),
      JSON.stringify({ history: "not-an-array" }),
      "utf-8",
    );

    const store = new JsonStore(dir);
    expect(await store.loadChannels()).toEqual([]);
    expect(await store.loadHistory()).toEqual([]);

    expect((await stat(path.join(dir, "channels.json.corrupted"))).isFile()).toBe(true);
    expect((await stat(path.join(dir, "history.json.corrupted"))).isFile()).toBe(true);
  });

  it("並列書き込みでもデータが失われず直列化される", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);

    await Promise.all([
      store.toggleChannel("111"),
      store.toggleChannel("222"),
      store.toggleChannel("333"),
    ]);

    expect(await store.loadChannels()).toEqual(["111", "222", "333"]);
  });
});
