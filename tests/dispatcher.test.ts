import { describe, expect, it } from "vitest";
import {
  broadcastToChannels,
  type ChannelResolver,
  type OutgoingMessage,
  type SendableChannel,
  sendDebugNotice,
} from "../src/dispatcher.js";

class FakeChannel implements SendableChannel {
  public readonly sentMessages: OutgoingMessage[] = [];

  public constructor(
    public readonly id: string,
    public readonly name: string,
    private readonly shouldFail = false,
  ) {}

  public async send(content: OutgoingMessage): Promise<void> {
    if (this.shouldFail) {
      throw new Error(`send failed for ${this.id}`);
    }
    this.sentMessages.push(content);
  }
}

class FakeResolver implements ChannelResolver {
  public constructor(private readonly channels: ReadonlyMap<string, FakeChannel>) {}

  public async resolveChannel(channelId: string): Promise<SendableChannel | null> {
    return this.channels.get(channelId) ?? null;
  }
}

describe("dispatcher", () => {
  it("一部チャンネルで解決・送信失敗が起きても残りの配信を継続する", async () => {
    const ch1 = new FakeChannel("1", "general");
    const ch2 = new FakeChannel("2", "broken", true);
    const ch4 = new FakeChannel("4", "vocaloid");
    const debugCh = new FakeChannel("999", "debug");

    const resolver = new FakeResolver(
      new Map([
        ["1", ch1],
        ["2", ch2],
        ["4", ch4],
        ["999", debugCh],
      ]),
    );

    const summary = await broadcastToChannels(
      resolver,
      ["1", "2", "3", "4"],
      "新着曲メッセージ",
      "999",
    );

    expect(summary).toEqual({
      total: 4,
      succeeded: 2,
      failedChannelIds: ["2", "3"],
    });
    expect(ch1.sentMessages).toEqual(["新着曲メッセージ"]);
    expect(ch4.sentMessages).toEqual(["新着曲メッセージ"]);
    expect(debugCh.sentMessages).toHaveLength(1);
    expect(debugCh.sentMessages[0]).toContain("2/4 channels");
    expect(debugCh.sentMessages[0]).toContain("2, 3");
  });

  it("デバッグチャンネル未設定や送信失敗時も例外を送出しない", async () => {
    const resolver = new FakeResolver(new Map([["999", new FakeChannel("999", "debug", true)]]));

    expect(await sendDebugNotice(resolver, null, "test")).toBe(false);
    expect(await sendDebugNotice(resolver, "888", "test")).toBe(false);
    expect(await sendDebugNotice(resolver, "999", "test")).toBe(false);
  });

  it("Embed オブジェクトと debugLabel を使って配信できる", async () => {
    const ch1 = new FakeChannel("1", "general");
    const debugCh = new FakeChannel("999", "debug");
    const resolver = new FakeResolver(
      new Map([
        ["1", ch1],
        ["999", debugCh],
      ]),
    );

    const payload: OutgoingMessage = { embeds: [{ title: "Test Song" }] };
    const summary = await broadcastToChannels(resolver, ["1"], payload, "999", "ラベル文字列");

    expect(summary).toEqual({ total: 1, succeeded: 1, failedChannelIds: [] });
    expect(ch1.sentMessages).toEqual([payload]);
    expect(debugCh.sentMessages[0]).toContain("Sent message to 1/1 channels: ラベル文字列");
  });
});
