/**
 * Discord Bot クライアントおよびスラッシュコマンド・定期配信タスク。
 */

import { Cron } from "croner";
import {
  ActivityType,
  type ChatInputCommandInteraction,
  Client,
  Events,
  GatewayIntentBits,
  type Interaction,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { JST_TIMEZONE, type Settings } from "./config.js";
import {
  broadcastToChannels,
  type DispatchSummary,
  type OutgoingMessage,
  type SendableChannel,
  sendDebugNotice,
} from "./dispatcher.js";
import { createLogger } from "./logger.js";
import { buildPickResultEmbed, buildRegisterResultEmbed } from "./message.js";
import { type FetchFn, type PickResult, pickSongMessage } from "./nicovideo.js";
import type { JsonStore } from "./storage.js";

const logger = createLogger("bot");

/**
 * スラッシュコマンド定義を構築する。
 */
export function buildSlashCommands(): SlashCommandBuilder[] {
  const registerCommand = new SlashCommandBuilder()
    .setName("register")
    .setDescription(
      "Register this channel for daily broadcasts, or unregister it if already registered.",
    )
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels);

  const pickCommand = new SlashCommandBuilder()
    .setName("pick")
    .setDescription(
      "Pick and share one random newly uploaded VOCALOID song from the previous day (JST).",
    );

  const testAdminCommand = new SlashCommandBuilder()
    .setName("test-admin")
    .setDescription("[Admin only] Send a private test post to you without updating history.")
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

  return [registerCommand, pickCommand, testAdminCommand];
}

export type DailyPostExecutionResult =
  | {
      readonly status: "dispatched";
      readonly summary: DispatchSummary;
      readonly pick: PickResult;
    }
  | {
      readonly status: "api_error";
      readonly pick: PickResult;
    }
  | {
      readonly status: "exception";
      readonly errorMessage: string;
    };

export interface VocaloidPickerBotOptions {
  readonly client?: Client;
  readonly fetchImpl?: FetchFn;
}

/**
 * 毎日定時に VOCALOID 新曲を配信する Discord Bot。
 */
export class VocaloidPickerBot {
  public readonly client: Client;
  private readonly settings: Settings;
  private readonly store: JsonStore;
  private readonly fetchImpl: FetchFn | undefined;
  private startupNotified = false;
  private cronJob: Cron | null = null;
  private pickQueue: Promise<void> = Promise.resolve();

  public constructor(settings: Settings, store: JsonStore, options: VocaloidPickerBotOptions = {}) {
    this.settings = settings;
    this.store = store;
    this.fetchImpl = options.fetchImpl;
    this.client =
      options.client ??
      new Client({
        intents: [GatewayIntentBits.Guilds],
      });

    this.client.on(Events.ClientReady, (readyClient) => {
      void this.handleClientReady(readyClient);
    });
    this.client.on(Events.InteractionCreate, (interaction) => {
      void this.handleInteraction(interaction);
    });
  }

  private withPickLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.pickQueue.then(fn, fn);
    this.pickQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Discord Gateway へログインし、Bot を起動する。
   */
  public async start(): Promise<void> {
    await this.client.login(this.settings.token);
  }

  /**
   * スケジュールタスクと Discord クライアントを安全に停止する。
   */
  public async stop(): Promise<void> {
    if (this.cronJob !== null) {
      this.cronJob.stop();
      this.cronJob = null;
    }
    await this.client.destroy();
  }

  /**
   * キャッシュまたは API からチャンネルを取得し、送信可能な場合のみ返す。
   */
  public async resolveChannel(channelId: string): Promise<SendableChannel | null> {
    let channel = this.client.channels.cache.get(channelId) ?? null;
    if (channel === null) {
      try {
        channel = await this.client.channels.fetch(channelId);
      } catch (error: unknown) {
        logger.warn(
          `Failed to fetch channel ${channelId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
    }

    if (channel === null || !channel.isTextBased() || !("send" in channel)) {
      logger.warn(`Channel ${channelId} does not support sending text messages.`);
      return null;
    }

    const channelName = "name" in channel && typeof channel.name === "string" ? channel.name : "dm";
    return {
      id: channel.id,
      name: channelName,
      send: (payload: OutgoingMessage) =>
        channel.send(payload as Parameters<typeof channel.send>[0]),
    };
  }

  /**
   * 定期配信の Cron ジョブを開始する（既に稼働中なら重複起動しない）。
   */
  public startSchedule(): void {
    if (this.cronJob !== null) {
      return;
    }
    const { hour, minute } = this.settings.dailyPostTime;
    const expression = `${minute} ${hour} * * *`;
    this.cronJob = new Cron(expression, { timezone: JST_TIMEZONE, protect: true }, () => {
      void this.runDailyPost();
    });
    logger.info(`Started daily broadcast schedule (cron="${expression}", tz=${JST_TIMEZONE})`);
  }

  /**
   * ClientReady イベント時の初期化（コマンド同期・プレゼンス・スケジュール・初回通知）。
   */
  public async handleClientReady(readyClient: Client<true>): Promise<void> {
    logger.info(`Bot is ready at ${new Date().toISOString()} (user=${readyClient.user.tag})`);
    readyClient.user.setActivity("今後千年草も生えない砂の惑星", {
      type: ActivityType.Playing,
    });

    try {
      await readyClient.application.commands.set(buildSlashCommands());
    } catch (error: unknown) {
      logger.error(
        `Failed to sync slash commands: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    this.startSchedule();

    // 再接続時の重複通知を防ぐため、初回起動時のみデバッグチャンネルへ通知する
    if (!this.startupNotified) {
      this.startupNotified = true;
      await sendDebugNotice(this, this.settings.debugChannelId, "ｷﾄﾞｳｼﾏｼﾀ！");
    }
  }

  /**
   * 毎日定時に前日の新着ボカロ曲を登録チャンネルへ配信する。
   */
  public async runDailyPost(): Promise<DailyPostExecutionResult> {
    try {
      const result = await this.withPickLock(() =>
        pickSongMessage(this.store, {
          searchTag: this.settings.searchTag,
          timeoutSeconds: this.settings.apiTimeoutSeconds,
          ...(this.fetchImpl !== undefined ? { fetchImpl: this.fetchImpl } : {}),
        }),
      );

      if (result.isError) {
        logger.error(`Failed to fetch song for daily broadcast: ${result.message}`);
        await sendDebugNotice(
          this,
          this.settings.debugChannelId,
          `Daily broadcast error: ${result.message}`,
        );
        return { status: "api_error", pick: result };
      }

      const channels = await this.store.loadChannels();
      const embed = buildPickResultEmbed(result);
      const summary = await broadcastToChannels(
        this,
        channels,
        { embeds: [embed] },
        this.settings.debugChannelId,
        result.message,
      );
      return { status: "dispatched", summary, pick: result };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`Unexpected error in daily broadcast task: ${message}`);
      await sendDebugNotice(
        this,
        this.settings.debugChannelId,
        `Daily broadcast exception: ${message}`,
      );
      return { status: "exception", errorMessage: message };
    }
  }

  /**
   * スラッシュコマンドのインタラクションを処理する。
   */
  public async handleInteraction(interaction: Interaction): Promise<void> {
    if (!interaction.isChatInputCommand()) {
      return;
    }

    try {
      if (interaction.commandName === "register") {
        await this.handleRegisterCommand(interaction);
      } else if (interaction.commandName === "pick") {
        await this.handlePickCommand(interaction);
      } else if (interaction.commandName === "test-admin") {
        await this.handleTestAdminCommand(interaction);
      }
    } catch (error: unknown) {
      logger.error(
        `Slash command error (${interaction.commandName}): ${error instanceof Error ? error.message : String(error)}`,
      );
      const errorMessage =
        "コマンドの実行中にエラーが発生しました。時間をおいて再度お試しください。";
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({
          content: errorMessage,
          flags: MessageFlags.Ephemeral,
        });
      } else {
        await interaction.reply({
          content: errorMessage,
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  }

  private async handleRegisterCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.inGuild()) {
      await interaction.reply({
        content: "このコマンドはサーバー内のチャンネルでのみ実行できます。",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
      await interaction.reply({
        content: "このコマンドを実行するには「チャンネルの管理」権限が必要です。",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const channelId = interaction.channelId;
    const channelObj = interaction.channel;
    const channelName =
      channelObj !== null && "name" in channelObj && typeof channelObj.name === "string"
        ? channelObj.name
        : "unknown";

    const added = await this.store.toggleChannel(channelId);
    const action = added ? "登録" : "解除";
    const responseText = `${channelId}(${channelName}) を${action}しました。`;

    await interaction.reply({
      embeds: [buildRegisterResultEmbed(channelId, channelName, added)],
    });
    await sendDebugNotice(
      this,
      this.settings.debugChannelId,
      `Executed /register by ${interaction.user.tag}: ${responseText}`,
    );
  }

  private async handlePickCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const result = await this.withPickLock(() =>
      pickSongMessage(this.store, {
        searchTag: this.settings.searchTag,
        timeoutSeconds: this.settings.apiTimeoutSeconds,
        ...(this.fetchImpl !== undefined ? { fetchImpl: this.fetchImpl } : {}),
      }),
    );

    await interaction.editReply({
      embeds: [buildPickResultEmbed(result)],
    });
    await sendDebugNotice(
      this,
      this.settings.debugChannelId,
      `Executed /pick (channel=${interaction.channelId}): ${result.message}`,
    );
  }

  private async handleTestAdminCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.inGuild()) {
      await interaction.reply({
        content: "このコマンドはサーバー内のチャンネルでのみ実行できます。",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      await interaction.reply({
        content: "このコマンドを実行するには「管理者」権限が必要です。",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await this.withPickLock(() =>
      pickSongMessage(this.store, {
        searchTag: this.settings.searchTag,
        timeoutSeconds: this.settings.apiTimeoutSeconds,
        saveHistory: false,
        ...(this.fetchImpl !== undefined ? { fetchImpl: this.fetchImpl } : {}),
      }),
    );

    logger.info(`Executed /test-admin by ${interaction.user.tag} (isError=${result.isError})`);
    await interaction.editReply({
      embeds: [buildPickResultEmbed(result)],
    });
  }
}
