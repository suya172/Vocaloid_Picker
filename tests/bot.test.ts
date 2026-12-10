import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type Client,
  type EmbedBuilder,
  type Interaction,
  MessageFlags,
  PermissionFlagsBits,
} from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSlashCommands, VocaloidPickerBot } from "../src/bot.js";
import type { Settings } from "../src/config.js";
import type { SendableChannel } from "../src/dispatcher.js";
import { JsonStore } from "../src/storage.js";

function createSettings(dataDir: string, debugChannelId: string | null = "999"): Settings {
  return {
    token: "dummy-token",
    debugChannelId,
    dailyPostTime: { hour: 21, minute: 30 },
    searchTag: "vocaloidオリジナル曲",
    dataDir,
    historyLimit: 100,
    apiTimeoutSeconds: 5.0,
    logLevel: "INFO",
  };
}

function createFakeClient(): {
  client: Client;
  setActivity: ReturnType<typeof vi.fn>;
  setCommands: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
} {
  const setActivity = vi.fn();
  const setCommands = vi.fn().mockResolvedValue(undefined);
  const destroy = vi.fn().mockResolvedValue(undefined);

  const client = {
    on: vi.fn(),
    login: vi.fn().mockResolvedValue("dummy-token"),
    destroy,
    user: {
      tag: "VocaloidPicker#0001",
      setActivity,
    },
    application: {
      commands: {
        set: setCommands,
      },
    },
    channels: {
      cache: new Map(),
      fetch: vi.fn().mockResolvedValue(null),
    },
  } as unknown as Client;

  return { client, setActivity, setCommands, destroy };
}

describe("VocaloidPickerBot", () => {
  const tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "voca-bot-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tempDirs.length = 0;
  });

  it("handleClientReady は初回のみデバッグチャンネルへ起動通知を送り、2回目は重複通知しない", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);
    await store.toggleChannel("100");
    const { client, setActivity, setCommands } = createFakeClient();

    const bot = new VocaloidPickerBot(createSettings(dir, "999"), store, { client });
    const debugSend = vi.fn().mockResolvedValue(undefined);
    const userSend = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(bot, "resolveChannel").mockImplementation(
      async (id): Promise<SendableChannel | null> => {
        if (id === "999") return { id: "999", name: "debug", send: debugSend };
        if (id === "100") return { id: "100", name: "user", send: userSend };
        return null;
      },
    );

    await bot.handleClientReady(client as unknown as Client<true>);
    await bot.handleClientReady(client as unknown as Client<true>);

    expect(setActivity).toHaveBeenCalledTimes(2);
    expect(setCommands).toHaveBeenCalledTimes(2);
    expect(debugSend).toHaveBeenCalledTimes(1);
    expect(debugSend).toHaveBeenCalledWith("ｷﾄﾞｳｼﾏｼﾀ！");
    expect(userSend).not.toHaveBeenCalled();

    await bot.stop();
  });

  it("runDailyPost は成功時に登録チャンネルへ配信し、エラー時はデバッグのみへ通知する", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);
    await store.toggleChannel("101");
    const { client } = createFakeClient();

    let callCount = 0;
    const fetchMock: typeof fetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            meta: { status: 200 },
            data: [{ contentId: "sm1", title: "テスト曲" }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ meta: { status: 500 } }), { status: 500 });
    };

    const bot = new VocaloidPickerBot(createSettings(dir, "999"), store, {
      client,
      fetchImpl: fetchMock,
    });

    const debugSend = vi.fn().mockResolvedValue(undefined);
    const targetSend = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(bot, "resolveChannel").mockImplementation(
      async (id): Promise<SendableChannel | null> => {
        if (id === "999") return { id: "999", name: "debug", send: debugSend };
        if (id === "101") return { id: "101", name: "target", send: targetSend };
        return null;
      },
    );

    await bot.runDailyPost();
    await bot.runDailyPost();

    expect(targetSend).toHaveBeenCalledTimes(1);
    const sentPayload = targetSend.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    const sentJson = sentPayload.embeds[0]?.toJSON();
    expect(sentJson?.title).toBe("テスト曲");
    expect(sentJson?.url).toBe("https://www.nicovideo.jp/watch/sm1");
    expect(debugSend).toHaveBeenCalledTimes(2);
    expect(debugSend.mock.calls[1]?.[0]).toContain("Daily broadcast error");

    await bot.stop();
  });

  it("/register は権限不足を Ephemeral で拒否し、権限ありの場合は登録・解除を切り替える", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);
    const { client } = createFakeClient();
    const bot = new VocaloidPickerBot(createSettings(dir, null), store, { client });

    const deniedReply = vi.fn().mockResolvedValue(undefined);
    const deniedInteraction = {
      isChatInputCommand: () => true,
      commandName: "register",
      inGuild: () => true,
      memberPermissions: { has: (perm: bigint) => perm !== PermissionFlagsBits.ManageChannels },
      channelId: "555",
      reply: deniedReply,
    } as unknown as Interaction;

    await bot.handleInteraction(deniedInteraction);
    expect(deniedReply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );
    expect(await store.loadChannels()).toEqual([]);

    const okReply = vi.fn().mockResolvedValue(undefined);
    const okInteraction = {
      isChatInputCommand: () => true,
      commandName: "register",
      inGuild: () => true,
      memberPermissions: { has: (perm: bigint) => perm === PermissionFlagsBits.ManageChannels },
      channelId: "555",
      channel: { name: "vocaloid" },
      user: { tag: "Tester#0001" },
      reply: okReply,
    } as unknown as Interaction;

    await bot.handleInteraction(okInteraction);
    expect(await store.loadChannels()).toEqual(["555"]);
    const registeredArg = okReply.mock.calls.at(-1)?.[0] as { embeds: EmbedBuilder[] };
    expect(registeredArg.embeds[0]?.toJSON().title).toBe("✅ チャンネルを登録しました");

    await bot.handleInteraction(okInteraction);
    expect(await store.loadChannels()).toEqual([]);
    const unregisteredArg = okReply.mock.calls.at(-1)?.[0] as { embeds: EmbedBuilder[] };
    expect(unregisteredArg.embeds[0]?.toJSON().title).toBe("🔕 チャンネルの登録を解除しました");

    await bot.stop();
  });

  it("/pick は deferReply の後に editReply で選曲結果を返す", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);
    const { client } = createFakeClient();

    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          meta: { status: 200 },
          data: [{ contentId: "sm77", title: "テスト曲" }],
        }),
        { status: 200 },
      );

    const bot = new VocaloidPickerBot(createSettings(dir, null), store, {
      client,
      fetchImpl: fetchMock,
    });

    const deferReply = vi.fn().mockResolvedValue(undefined);
    const editReply = vi.fn().mockResolvedValue(undefined);
    const interaction = {
      isChatInputCommand: () => true,
      commandName: "pick",
      channelId: "777",
      deferReply,
      editReply,
    } as unknown as Interaction;

    await bot.handleInteraction(interaction);

    expect(deferReply).toHaveBeenCalledTimes(1);
    const pickReplyArg = editReply.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    const pickJson = pickReplyArg.embeds[0]?.toJSON();
    expect(pickJson?.title).toBe("テスト曲");
    expect(pickJson?.url).toBe("https://www.nicovideo.jp/watch/sm77");

    await bot.stop();
  });

  it("stop で Cron と Discord クライアントを破棄する", async () => {
    const dir = await createTempDir();
    const { client, destroy } = createFakeClient();
    const bot = new VocaloidPickerBot(createSettings(dir, null), new JsonStore(dir), { client });

    bot.startSchedule();
    await bot.stop();

    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("buildSlashCommands に register, pick, test-admin が含まれ、test-admin は管理者限定である", () => {
    const commands = buildSlashCommands().map((cmd) => cmd.toJSON());
    expect(commands.map((cmd) => cmd.name)).toEqual(["register", "pick", "test-admin"]);

    for (const cmd of commands) {
      expect(cmd.description).toMatch(/^[\x20-\x7E]+$/);
    }

    const testAdmin = commands.find((cmd) => cmd.name === "test-admin");
    expect(testAdmin?.default_member_permissions).toBe(String(PermissionFlagsBits.Administrator));
  });

  it("/test-admin は管理者以外のユーザーを Ephemeral で拒否し、配信や履歴更新を行わない", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);
    await store.toggleChannel("101");
    const { client } = createFakeClient();

    const fetchMock = vi.fn<typeof fetch>();
    const bot = new VocaloidPickerBot(createSettings(dir, "999"), store, {
      client,
      fetchImpl: fetchMock,
    });

    const deniedReply = vi.fn().mockResolvedValue(undefined);
    const nonAdminInteraction = {
      isChatInputCommand: () => true,
      commandName: "test-admin",
      inGuild: () => true,
      memberPermissions: {
        has: (perm: bigint) => perm === PermissionFlagsBits.ManageChannels,
      },
      reply: deniedReply,
    } as unknown as Interaction;

    await bot.handleInteraction(nonAdminInteraction);

    expect(deniedReply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "このコマンドを実行するには「管理者」権限が必要です。",
        flags: MessageFlags.Ephemeral,
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await store.loadHistory()).toEqual([]);

    await bot.stop();
  });

  it("/test-admin は管理者実行時に実行者のみへ Ephemeral 返信し、他チャンネル送信や履歴更新を行わない", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);
    await store.toggleChannel("101");
    await store.toggleChannel("102");
    const { client } = createFakeClient();

    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          meta: { status: 200 },
          data: [{ contentId: "sm888", title: "管理者テスト曲" }],
        }),
        { status: 200 },
      );

    const bot = new VocaloidPickerBot(createSettings(dir, "999"), store, {
      client,
      fetchImpl: fetchMock,
    });

    const send101 = vi.fn().mockResolvedValue(undefined);
    const send102 = vi.fn().mockResolvedValue(undefined);
    const debugSend = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(bot, "resolveChannel").mockImplementation(
      async (id): Promise<SendableChannel | null> => {
        if (id === "101") return { id: "101", name: "ch1", send: send101 };
        if (id === "102") return { id: "102", name: "ch2", send: send102 };
        if (id === "999") return { id: "999", name: "debug", send: debugSend };
        return null;
      },
    );

    const deferReply = vi.fn().mockResolvedValue(undefined);
    const editReply = vi.fn().mockResolvedValue(undefined);
    const adminInteraction = {
      isChatInputCommand: () => true,
      commandName: "test-admin",
      inGuild: () => true,
      memberPermissions: {
        has: (perm: bigint) => perm === PermissionFlagsBits.Administrator,
      },
      user: { tag: "Admin#0001" },
      deferReply,
      editReply,
    } as unknown as Interaction;

    await bot.handleInteraction(adminInteraction);

    expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(send101).not.toHaveBeenCalled();
    expect(send102).not.toHaveBeenCalled();
    expect(debugSend).not.toHaveBeenCalled();
    expect(await store.loadHistory()).toEqual([]);
    const adminReplyArg = editReply.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    const adminJson = adminReplyArg.embeds[0]?.toJSON();
    expect(adminJson?.title).toBe("管理者テスト曲");
    expect(adminJson?.url).toBe("https://www.nicovideo.jp/watch/sm888");

    await bot.stop();
  });

  it("/test-admin 実行時に API エラーが発生した場合は他チャンネルへ送信せずエラーメッセージを返す", async () => {
    const dir = await createTempDir();
    const store = new JsonStore(dir);
    await store.toggleChannel("101");
    const { client } = createFakeClient();

    const fetchMock: typeof fetch = async () =>
      new Response(JSON.stringify({ meta: { status: 400 } }), { status: 400 });

    const bot = new VocaloidPickerBot(createSettings(dir, null), store, {
      client,
      fetchImpl: fetchMock,
    });

    const send101 = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(bot, "resolveChannel").mockResolvedValue({ id: "101", name: "ch1", send: send101 });

    const deferReply = vi.fn().mockResolvedValue(undefined);
    const editReply = vi.fn().mockResolvedValue(undefined);
    const adminInteraction = {
      isChatInputCommand: () => true,
      commandName: "test-admin",
      inGuild: () => true,
      memberPermissions: {
        has: (perm: bigint) => perm === PermissionFlagsBits.Administrator,
      },
      user: { tag: "Admin#0001" },
      deferReply,
      editReply,
    } as unknown as Interaction;

    await bot.handleInteraction(adminInteraction);

    expect(send101).not.toHaveBeenCalled();
    const errReplyArg = editReply.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    const errJson = errReplyArg.embeds[0]?.toJSON();
    expect(errJson?.title).toBe("⚠️ 取得エラー");
    expect(errJson?.description).toBe("エラー：パラメータが不正です。");

    await bot.stop();
  });
});
