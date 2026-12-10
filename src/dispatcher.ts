/**
 * チャンネル配信およびデバッグ通知のオーケストレーション層（discord.js 非依存）。
 */

import { createLogger } from "./logger.js";

const logger = createLogger("dispatcher");

export type OutgoingMessage =
  | string
  | {
      readonly content?: string;
      readonly embeds?: readonly unknown[];
    };

export interface SendableChannel {
  readonly id: string;
  readonly name: string;
  send(message: OutgoingMessage): Promise<unknown>;
}

export interface ChannelResolver {
  resolveChannel(channelId: string): Promise<SendableChannel | null>;
}

export interface DispatchSummary {
  readonly total: number;
  readonly succeeded: number;
  readonly failedChannelIds: readonly string[];
}

/**
 * デバッグチャンネルへ通知を送る。未設定・失敗時も例外を送出しない。
 */
export async function sendDebugNotice(
  resolver: ChannelResolver,
  debugChannelId: string | null,
  message: string,
): Promise<boolean> {
  if (debugChannelId === null) {
    logger.debug(`Skipping debug notice because DEBUG_CHANNEL_ID is not set: ${message}`);
    return false;
  }

  try {
    const channel = await resolver.resolveChannel(debugChannelId);
    if (channel === null) {
      logger.warn(`Debug channel not found: ${debugChannelId}`);
      return false;
    }
    await channel.send(message);
    return true;
  } catch (error: unknown) {
    logger.warn(
      `Failed to send message to debug channel (${debugChannelId}): ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/**
 * 登録された全チャンネルへ独立して送信し、サマリーをデバッグチャンネルへ通知する。
 */
export async function broadcastToChannels(
  resolver: ChannelResolver,
  channelIds: readonly string[],
  message: OutgoingMessage,
  debugChannelId: string | null = null,
  debugLabel?: string,
): Promise<DispatchSummary> {
  const total = channelIds.length;
  if (total === 0) {
    logger.warn("No registered channels; skipping broadcast.");
    await sendDebugNotice(resolver, debugChannelId, "Broadcast skipped: no registered channels.");
    return { total: 0, succeeded: 0, failedChannelIds: [] };
  }

  let succeeded = 0;
  const failedChannelIds: string[] = [];

  for (const channelId of channelIds) {
    try {
      const channel = await resolver.resolveChannel(channelId);
      if (channel === null) {
        logger.warn(`Target channel not found: ${channelId}`);
        failedChannelIds.push(channelId);
        continue;
      }
      await channel.send(message);
      succeeded += 1;
    } catch (error: unknown) {
      logger.warn(
        `Failed to send message to channel ${channelId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      failedChannelIds.push(channelId);
    }
  }

  const summary: DispatchSummary = {
    total,
    succeeded,
    failedChannelIds,
  };

  const label = debugLabel ?? (typeof message === "string" ? message : "(embed)");
  let debugText = `Sent message to ${summary.succeeded}/${summary.total} channels: ${label}`;
  if (summary.failedChannelIds.length > 0) {
    debugText += `\n(Failed channels: ${summary.failedChannelIds.join(", ")})`;
  }

  await sendDebugNotice(resolver, debugChannelId, debugText);
  return summary;
}
