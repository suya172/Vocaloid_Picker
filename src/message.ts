/**
 * Discord Embed メッセージのビルダーおよび表示フォーマットヘルパー。
 */

import { EmbedBuilder } from "discord.js";
import { getVideoWatchUrl, type PickResult, type VideoItem } from "./nicovideo.js";

export const COLOR_MIKU = 0x39c5bb;
export const COLOR_INFO = 0x5865f2;
export const COLOR_ERROR = 0xed4245;

/**
 * 秒数を M:SS または H:MM:SS 形式に整形する。
 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

/**
 * タグ配列を最大 maxTags 件のインラインコードバッジ文字列へ整形する。
 */
export function formatTagBadges(tags: readonly string[], maxTags = 5): string {
  if (tags.length === 0) {
    return "";
  }
  const visible = tags.slice(0, maxTags).map((tag) => `\`${tag.replaceAll("`", "'")}\``);
  const remaining = tags.length - visible.length;
  return remaining > 0 ? `${visible.join(" ")} +${remaining}` : visible.join(" ");
}

/**
 * 指定文字数を超えるテキストを末尾省略記号付きで切り詰める。
 */
export function truncateText(text: string, maxLength: number): string {
  if (maxLength <= 0) {
    return "";
  }
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength === 1) {
    return "…";
  }
  return `${text.slice(0, maxLength - 1)}…`;
}

/**
 * 楽曲紹介用のコンパクトな Discord Embed を構築する。
 */
export function buildSongEmbed(video: VideoItem): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLOR_MIKU)
    .setAuthor({ name: "🎵 今日の新着ボカロ曲" })
    .setTitle(truncateText(video.title, 256))
    .setURL(getVideoWatchUrl(video.contentId))
    .setFooter({ text: `Niconico • ${video.contentId}` });

  if (video.thumbnailUrl !== undefined) {
    embed.setImage(video.thumbnailUrl);
  }

  const descriptionLines: string[] = [];
  if (video.lengthSeconds !== undefined) {
    descriptionLines.push(`⏱️ ${formatDuration(video.lengthSeconds)}`);
  }
  if (video.tags !== undefined && video.tags.length > 0) {
    descriptionLines.push(formatTagBadges(video.tags));
  }
  if (descriptionLines.length > 0) {
    embed.setDescription(descriptionLines.join("\n"));
  }

  if (video.startTime !== undefined) {
    const parsedDate = new Date(video.startTime);
    if (Number.isFinite(parsedDate.getTime())) {
      embed.setTimestamp(parsedDate);
    }
  }

  return embed;
}

/**
 * 選曲結果（成功・0件・APIエラー）に応じた Discord Embed を構築する。
 */
export function buildPickResultEmbed(result: PickResult): EmbedBuilder {
  if (result.isError) {
    return new EmbedBuilder()
      .setColor(COLOR_ERROR)
      .setTitle("⚠️ 取得エラー")
      .setDescription(result.message);
  }

  if (result.video !== null) {
    return buildSongEmbed(result.video);
  }

  return new EmbedBuilder()
    .setColor(COLOR_INFO)
    .setTitle("🎵 今日の新着ボカロ曲")
    .setDescription(result.message);
}

/**
 * /register コマンドの登録・解除結果に応じた Discord Embed を構築する。
 */
export function buildRegisterResultEmbed(
  channelId: string,
  channelName: string,
  added: boolean,
): EmbedBuilder {
  if (added) {
    return new EmbedBuilder()
      .setColor(COLOR_MIKU)
      .setTitle("✅ チャンネルを登録しました")
      .setDescription(
        `<#${channelId}> (\`${channelName}\`) に毎日定時で新着ボカロ曲を配信します。`,
      );
  }

  return new EmbedBuilder()
    .setColor(COLOR_INFO)
    .setTitle("🔕 チャンネルの登録を解除しました")
    .setDescription(`<#${channelId}> (\`${channelName}\`) への定期配信を停止しました。`);
}
