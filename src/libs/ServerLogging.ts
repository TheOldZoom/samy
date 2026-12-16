import {
  EmbedBuilder,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type GuildBasedChannel,
  type Message,
  type PartialMessage,
  type Role,
} from "discord.js";
import prisma from "@/libs/Prisma";
import type Client from "@/classes/Client";

export type LogCategory =
  | "messages"
  | "members"
  | "moderation"
  | "channels"
  | "roles"
  | "server"
  | "voice"
  | "invites";

type Config = {
  analyticsEnabled: boolean;
  logDefaultChannelId: string | null;
  logIgnoredChannelIds: string[];
  logIgnoredRoleIds: string[];
  logBotsEnabled: boolean;
} & Record<string, boolean | string | string[] | null>;

const configCache = new Map<string, { config: Config; expiresAt: number }>();
const messageCache = new Map<
  string,
  Map<string, { content: string; authorIsBot: boolean; expiresAt: number }>
>();
const CACHE_TTL_MS = 30 * 60 * 1000;
// Message text is retained in memory for 30 minutes, with a 2,000-entry cap per guild.
const MAX_MESSAGE_CACHE_PER_GUILD = 2_000;
const warningCooldown = new Map<string, number>();

export function invalidateLogConfig(guildId: string) {
  configCache.delete(guildId);
}

async function getConfig(guildId: string): Promise<Config | null> {
  const cached = configCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.config;
  const config = await prisma.guildConfig.findUnique({ where: { guildId } });
  if (!config) return null;
  const typed = config as unknown as Config;
  configCache.set(guildId, {
    config: typed,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });
  return typed;
}

function ignoredChannel(config: Config, channelId?: string | null) {
  return Boolean(channelId && config.logIgnoredChannelIds.includes(channelId));
}

function ignoredMember(config: Config, member?: GuildMember | null) {
  return Boolean(
    member &&
    member.roles.cache.some((role) =>
      config.logIgnoredRoleIds.includes(role.id),
    ),
  );
}

export async function cacheMessageContent(message: Message) {
  if (!message.guildId) return;
  let cache = messageCache.get(message.guildId);
  if (!cache) {
    cache = new Map();
    messageCache.set(message.guildId, cache);
  }
  cache.set(message.id, {
    content: message.content.slice(0, 4_000),
    authorIsBot: message.author.bot,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  if (cache.size > MAX_MESSAGE_CACHE_PER_GUILD) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
}

export function getCachedMessageContent(guildId: string, messageId: string) {
  const cache = messageCache.get(guildId);
  const entry = cache?.get(messageId);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.content;
}

export function getCachedMessageAuthorIsBot(
  guildId: string,
  messageId: string,
) {
  const cache = messageCache.get(guildId);
  const entry = cache?.get(messageId);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.authorIsBot;
}

export async function sendServerLog(
  client: Client,
  guild: Guild,
  category: LogCategory,
  title: string,
  description: string,
  options: {
    actorId?: string;
    targetId?: string;
    channelId?: string;
    ignoredMember?: GuildMember | null;
    botAction?: boolean;
  } = {},
) {
  const config = await getConfig(guild.id);
  if (!config) return;
  if (!config[`log${category[0]?.toUpperCase()}${category.slice(1)}Enabled`])
    return;
  if (options.botAction && !config.logBotsEnabled) return;
  if (ignoredChannel(config, options.channelId)) return;
  if (ignoredMember(config, options.ignoredMember ?? null)) return;

  const channelId =
    (config[`log${category[0]?.toUpperCase()}${category.slice(1)}ChannelId`] as
      string | null) || config.logDefaultChannelId;
  if (!channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased() || !("send" in channel)) return;
  const bot = guild.members.me;
  if (
    bot &&
    !channel
      .permissionsFor(bot)
      ?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ])
  ) {
    const key = `${guild.id}:${channelId}`;
    if (!warningCooldown.get(key) || warningCooldown.get(key)! < Date.now()) {
      warningCooldown.set(key, Date.now() + 5 * 60 * 1000);
      client.logger.warn(
        { guildId: guild.id, channelId, category },
        "Server log channel permissions are missing",
      );
    }
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description.slice(0, 4_000))
    .setTimestamp(new Date())
    .setColor(0x5865f2);

  try {
    await channel.send({ embeds: [embed] });
  } catch (error) {
    const key = `${guild.id}:${channelId}`;
    if (!warningCooldown.get(key) || warningCooldown.get(key)! < Date.now()) {
      warningCooldown.set(key, Date.now() + 5 * 60 * 1000);
      client.logger.warn(
        { err: error, guildId: guild.id, channelId, category },
        "Could not send server log",
      );
    }
  }

  await prisma.guildLogEvent
    .create({
      data: {
        guildId: guild.id,
        category,
        title,
        metadata: {
          description: description.slice(0, 2_000),
          actorId: options.actorId ?? null,
          targetId: options.targetId ?? null,
          channelId: options.channelId ?? null,
        },
      },
    })
    .catch((error) => {
      client.logger.warn(
        { err: error, guildId: guild.id },
        "Could not store server log activity",
      );
    });
}

export function logIsBotMember(member: GuildMember | null) {
  return member?.user.bot === true;
}
