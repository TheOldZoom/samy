import { describe, expect, test } from "bun:test";
import {
  ChannelType,
  Collection,
  PermissionFlagsBits,
  PermissionsBitField,
  type Guild,
  type GuildBasedChannel,
} from "discord.js";
import { logActionColor } from "@/libs/ServerLogging";
import {
  isValidAnalyticsRetentionDays,
  logChannelRouting,
  setupGuildLogChannels,
} from "./guild-logs-analytics";

describe("server log colours", () => {
  test("uses destructive colours for deletes and positive colours for creates", () => {
    expect(logActionColor("delete")).toBe(0xed4245);
    expect(logActionColor("ban")).toBe(0xed4245);
    expect(logActionColor("create")).toBe(0x57f287);
    expect(logActionColor("unban")).toBe(0x57f287);
    expect(logActionColor("update")).toBe(0xfaa61a);
    expect(logActionColor("voice")).toBe(0x5865f2);
  });
});

describe("analytics retention limit", () => {
  test("allows up to three years and rejects longer retention", () => {
    expect(isValidAnalyticsRetentionDays(365)).toBe(true);
    expect(isValidAnalyticsRetentionDays(1095)).toBe(true);
    expect(isValidAnalyticsRetentionDays(1096)).toBe(false);
  });
});

describe("server log channel setup", () => {
  test("routes each event type to its generated channel", () => {
    expect(
      logChannelRouting({
        messages: "messages-id",
        members: "members-id",
        moderation: "moderation-id",
        channels: "channels-id",
        roles: "roles-id",
        server: "server-id",
        voice: "voice-id",
        invites: "invites-id",
      }),
    ).toEqual({
      logMessagesEnabled: true,
      logMessagesChannelId: "messages-id",
      logMembersEnabled: true,
      logMembersChannelId: "members-id",
      logModerationEnabled: true,
      logModerationChannelId: "moderation-id",
      logChannelsEnabled: true,
      logChannelsChannelId: "channels-id",
      logRolesEnabled: true,
      logRolesChannelId: "roles-id",
      logServerEnabled: true,
      logServerChannelId: "server-id",
      logVoiceEnabled: true,
      logVoiceChannelId: "voice-id",
      logInvitesEnabled: true,
      logInvitesChannelId: "invites-id",
    });
  });

  test("creates the category once, reuses its channels, and stores routing", async () => {
    const channelStore = new Collection<string, GuildBasedChannel>();
    let createCalls = 0;
    const guild = {
      id: "123456789012345678",
      roles: { everyone: { id: "123456789012345678" } },
      members: {
        me: {
          id: "234567890123456789",
          permissions: new PermissionsBitField(
            PermissionFlagsBits.ManageChannels,
          ),
        },
      },
      channels: {
        fetch: async () => channelStore,
        create: async (options: {
          name: string;
          type: ChannelType;
          parent?: string;
        }) => {
          createCalls++;
          const channel = {
            id: `300000000000000${createCalls.toString().padStart(5, "0")}`,
            name: options.name,
            type: options.type,
            parentId: options.parent ?? null,
            permissionOverwrites: { cache: new Collection() },
          } as unknown as GuildBasedChannel;
          channelStore.set(channel.id, channel);
          return channel;
        },
      },
    } as unknown as Guild;
    const saved: Array<{ guildId: string; settings: object }> = [];
    const persistRouting = async (guildId: string, settings: object) => {
      saved.push({ guildId, settings });
    };

    const first = await setupGuildLogChannels(
      guild,
      "Test setup",
      persistRouting,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.channelsCreated).toBe(8);
    expect(first.channelsReused).toBe(0);
    expect(first.channels.map(({ name }) => name)).toEqual([
      "messages",
      "members",
      "moderation",
      "channels",
      "roles",
      "server",
      "voice",
      "invites",
    ]);
    expect(createCalls).toBe(9);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.settings).toMatchObject({
      logMessagesEnabled: true,
      logMessagesChannelId: first.channels[0]?.id,
      logInvitesEnabled: true,
      logInvitesChannelId: first.channels[7]?.id,
    });

    const second = await setupGuildLogChannels(
      guild,
      "Test setup",
      persistRouting,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.channelsCreated).toBe(0);
    expect(second.channelsReused).toBe(8);
    expect(createCalls).toBe(9);
    expect(saved).toHaveLength(2);
  });
});
