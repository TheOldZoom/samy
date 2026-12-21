import { isModuleEnabled } from "@/modules/settings";
import {
  ChannelType,
  PermissionFlagsBits,
  WebhookClient,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type Message,
  type NewsChannel,
  type PartialGuildMember,
  type TextChannel,
} from "discord.js";
import prisma from "@/libs/Prisma";
import type Client from "@/classes/Client";
import { icons } from "@/utils/icons";
import { Container, Section, Separator, Text, v2 } from "@/utils/ui/components";

export type LogCategory =
  | "messages"
  | "members"
  | "moderation"
  | "channels"
  | "roles"
  | "server"
  | "voice"
  | "invites";

export type LogAction =
  | "create"
  | "update"
  | "delete"
  | "join"
  | "leave"
  | "add"
  | "remove"
  | "ban"
  | "unban"
  | "kick"
  | "mute"
  | "unmute"
  | "timeout"
  | "untimeout"
  | "warn"
  | "voice"
  | "info";

export type LogField = {
  label: string;
  value: string;
  block?: boolean;
};

export type ServerLogInput = {
  category: LogCategory;
  action: LogAction;
  title: string;
  icon?: string;
  description?: string;
  fields?: LogField[];
  actorId?: string;
  targetId?: string;
  channelId?: string;
  ignoredMember?: GuildMember | PartialGuildMember | null;
  botAction?: boolean;
  thumbnailUrl?: string;
};

type Config = {
  analyticsEnabled: boolean;
  logDefaultChannelId: string | null;
  logIgnoredChannelIds: string[];
  logIgnoredRoleIds: string[];
  logBotsEnabled: boolean;
} & Record<string, boolean | string | string[] | null>;

const ACTION_COLORS: Record<LogAction, number> = {
  create: 0x57f287,
  join: 0x57f287,
  add: 0x57f287,
  unban: 0x57f287,
  unmute: 0x57f287,
  untimeout: 0x57f287,
  delete: 0xed4245,
  leave: 0xed4245,
  remove: 0xed4245,
  ban: 0xed4245,
  kick: 0xed4245,
  timeout: 0xed4245,
  update: 0xfaa61a,
  mute: 0xfaa61a,
  warn: 0xfaa61a,
  voice: 0x5865f2,
  info: 0x5865f2,
};

export function logActionColor(action: LogAction) {
  return ACTION_COLORS[action];
}

const CATEGORY_LABELS: Record<LogCategory, string> = {
  messages: "Messages",
  members: "Members",
  moderation: "Moderation",
  channels: "Channels",
  roles: "Roles",
  server: "Server",
  voice: "Voice",
  invites: "Invites",
};

const CATEGORY_ICONS: Record<LogCategory, string> = {
  messages: icons.message,
  members: icons.rmembers,
  moderation: icons.hammer,
  channels: icons.channel,
  roles: icons.roles,
  server: icons.settings,
  voice: icons.headphone,
  invites: icons.invite,
};

const WEBHOOK_NAME = "Samy Logs";
const WEBHOOK_CACHE_TTL_MS = 10 * 60 * 1000;
const STALE_WEBHOOK_CODES = new Set([10003, 10004, 10015, 50027]);

type WebhookEntry = {
  webhookId: string;
  token: string;
  webhook: WebhookClient;
  expiresAt: number;
};

type WebhookChannel = TextChannel | NewsChannel;

const configCache = new Map<
  string,
  { config: Promise<Config | null>; expiresAt: number }
>();
const messageCache = new Map<
  string,
  Map<string, { content: string; authorIsBot: boolean; expiresAt: number }>
>();
const webhookCache = new Map<string, WebhookEntry>();
const webhookCreateCooldown = new Map<string, number>();
const MAX_WEBHOOK_CACHE = 1_000;
const MESSAGE_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_MESSAGE_CACHE_PER_GUILD = 2_000;
const warningCooldown = new Map<string, number>();

export function invalidateLogConfig(guildId: string) {
  configCache.delete(guildId);
  const prefix = `${guildId}:`;
  for (const key of webhookCache.keys()) {
    if (key.startsWith(prefix)) webhookCache.delete(key);
  }
  for (const key of webhookCreateCooldown.keys()) {
    if (key.startsWith(prefix)) webhookCreateCooldown.delete(key);
  }
}

async function getConfig(guildId: string): Promise<Config | null> {
  const cached = configCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.config;
  const config = Promise.all([
    prisma.guildConfig.findUnique({ where: { guildId } }),
    isModuleEnabled(guildId, "server-logs"),
  ]).then(([row, enabled]) =>
    enabled ? (row as unknown as Config | null) : null,
  );
  const entry = { config, expiresAt: Date.now() + 5 * 60 * 1000 };
  configCache.set(guildId, entry);
  try {
    return await config;
  } catch (error) {
    if (configCache.get(guildId) === entry) configCache.delete(guildId);
    throw error;
  }
}

function ignoredChannel(config: Config, channelId?: string | null) {
  return Boolean(channelId && config.logIgnoredChannelIds.includes(channelId));
}

function ignoredMember(
  config: Config,
  member?: GuildMember | PartialGuildMember | null,
) {
  return Boolean(
    member &&
    member.roles.cache.some((role) =>
      config.logIgnoredRoleIds.includes(role.id),
    ),
  );
}

function warnOnce(
  client: Client,
  guildId: string,
  channelId: string,
  kind: string,
  data: Record<string, unknown>,
  message: string,
) {
  const key = `${guildId}:${channelId}:${kind}`;
  const now = Date.now();
  if ((warningCooldown.get(key) ?? 0) > now) return;
  warningCooldown.set(key, now + 5 * 60 * 1000);
  client.logger.warn({ ...data, guildId, channelId }, message);
}

function discordErrorCode(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "number"
  )
    return error.code;
  return null;
}

export async function cacheMessageContent(message: Message) {
  if (!message.guildId) return;
  let cache = messageCache.get(message.guildId);
  if (!cache) {
    cache = new Map();
    messageCache.set(message.guildId, cache);
  }
  const now = Date.now();
  cache.set(message.id, {
    content: message.content.slice(0, 4_000),
    authorIsBot: message.author.bot,
    expiresAt: now + MESSAGE_CACHE_TTL_MS,
  });
  if (cache.size > MAX_MESSAGE_CACHE_PER_GUILD) {
    for (const [id, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(id);
    }
    while (cache.size > MAX_MESSAGE_CACHE_PER_GUILD) {
      const oldest = cache.keys().next().value;
      if (!oldest) break;
      cache.delete(oldest);
    }
  }
}

export function getCachedMessageContent(guildId: string, messageId: string) {
  const cache = messageCache.get(guildId);
  const entry = cache?.get(messageId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache?.delete(messageId);
    return null;
  }
  return entry.content;
}

export function getCachedMessageAuthorIsBot(
  guildId: string,
  messageId: string,
) {
  const cache = messageCache.get(guildId);
  const entry = cache?.get(messageId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache?.delete(messageId);
    return null;
  }
  return entry.authorIsBot;
}

function webhookKey(guildId: string, channelId: string) {
  return `${guildId}:${channelId}`;
}

function setCachedWebhook(key: string, entry: WebhookEntry) {
  if (webhookCache.size >= MAX_WEBHOOK_CACHE) {
    for (const [cachedKey, cached] of webhookCache) {
      if (cached.expiresAt <= Date.now()) webhookCache.delete(cachedKey);
    }
    if (webhookCache.size >= MAX_WEBHOOK_CACHE) {
      const oldest = webhookCache.keys().next().value;
      if (oldest) webhookCache.delete(oldest);
    }
  }
  webhookCache.set(key, entry);
}

function isWebhookChannel(
  channel: GuildBasedChannel | null,
): channel is WebhookChannel {
  return Boolean(
    channel &&
    (channel.type === ChannelType.GuildText ||
      channel.type === ChannelType.GuildAnnouncement) &&
    typeof (channel as WebhookChannel).createWebhook === "function",
  );
}

async function getWebhookEntry(guildId: string, channelId: string) {
  const key = webhookKey(guildId, channelId);
  const cached = webhookCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const record = await prisma.guildLogWebhook.findUnique({
    where: { guildId_channelId: { guildId, channelId } },
  });
  if (!record) return null;
  const entry: WebhookEntry = {
    webhookId: record.webhookId,
    token: record.token,
    webhook: new WebhookClient({
      id: record.webhookId,
      token: record.token,
    }),
    expiresAt: Date.now() + WEBHOOK_CACHE_TTL_MS,
  };
  setCachedWebhook(key, entry);
  return entry;
}

async function deleteWebhookRecord(guildId: string, channelId: string) {
  webhookCache.delete(webhookKey(guildId, channelId));
  await prisma.guildLogWebhook
    .deleteMany({ where: { guildId, channelId } })
    .catch(() => null);
}

export async function deleteLogWebhookForChannel(
  guildId: string,
  channelId: string,
) {
  await deleteWebhookRecord(guildId, channelId);
}

function botAvatarUrl(client: Client, guild?: Guild) {
  return (
    guild?.members.me?.displayAvatarURL({ extension: "png", size: 256 }) ??
    client.user?.displayAvatarURL({ extension: "png", size: 256 })
  );
}

async function createLogWebhook(
  client: Client,
  guild: Guild,
  channel: WebhookChannel,
) {
  const bot =
    guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!bot) return null;
  if (!channel.permissionsFor(bot)?.has(PermissionFlagsBits.ManageWebhooks))
    return null;

  const webhook = await channel.createWebhook({
    name: WEBHOOK_NAME,
    avatar: botAvatarUrl(client, guild),
    reason: "Server log delivery",
  });
  if (!webhook.token) {
    await webhook.delete().catch(() => null);
    return null;
  }

  try {
    const record = await prisma.guildLogWebhook.upsert({
      where: {
        guildId_channelId: { guildId: guild.id, channelId: channel.id },
      },
      create: {
        guildId: guild.id,
        channelId: channel.id,
        webhookId: webhook.id,
        token: webhook.token,
      },
      update: { webhookId: webhook.id, token: webhook.token },
    });
    const entry: WebhookEntry = {
      webhookId: record.webhookId,
      token: record.token,
      webhook: new WebhookClient({
        id: record.webhookId,
        token: record.token,
      }),
      expiresAt: Date.now() + WEBHOOK_CACHE_TTL_MS,
    };
    setCachedWebhook(webhookKey(guild.id, channel.id), entry);
    return entry;
  } catch (error) {
    await webhook.delete().catch(() => null);
    throw error;
  }
}

export async function ensureLogWebhook(
  guild: Guild,
  channel: GuildBasedChannel,
): Promise<"created" | "reused" | "failed" | "unsupported"> {
  if (!isWebhookChannel(channel)) return "unsupported";
  const client = guild.client as Client | undefined;
  if (!client?.user) return "unsupported";

  const existing = await prisma.guildLogWebhook
    .findUnique({
      where: {
        guildId_channelId: { guildId: guild.id, channelId: channel.id },
      },
    })
    .catch(() => null);
  if (existing) {
    await new WebhookClient({ id: existing.webhookId, token: existing.token })
      .edit({ name: WEBHOOK_NAME, avatar: botAvatarUrl(client, guild) })
      .catch(() => null);
    return "reused";
  }

  try {
    const created = await createLogWebhook(client, guild, channel);
    return created ? "created" : "failed";
  } catch (error) {
    client.logger.warn(
      { err: error, guildId: guild.id, channelId: channel.id },
      "Could not create server log webhook",
    );
    return "failed";
  }
}

function resolveAvatar(guild: Guild, userId?: string) {
  if (!userId) return null;
  const member = guild.members.cache.get(userId);
  if (member) return member.displayAvatarURL({ extension: "png", size: 128 });
  return (
    guild.client?.users?.cache
      .get(userId)
      ?.displayAvatarURL({ extension: "png", size: 128 }) ?? null
  );
}

function truncate(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function buildLogContainer(guild: Guild, input: ServerLogInput) {
  const container = new Container(logActionColor(input.action));
  const icon = input.icon ?? CATEGORY_ICONS[input.category];
  const categoryLabel = CATEGORY_LABELS[input.category];
  const thumbnail =
    input.thumbnailUrl ??
    resolveAvatar(guild, input.actorId) ??
    resolveAvatar(guild, input.targetId);

  if (thumbnail) {
    container.section(
      Section({
        title: `${icon} ${input.title}`,
        description: `-# ${categoryLabel}`,
        thumbnail,
      }),
    );
  } else {
    container.text(
      Text(`## ${icon} ${input.title}`),
      Text(`-# ${categoryLabel}`),
    );
  }

  const lines: string[] = [];
  const flushLines = () => {
    if (!lines.length) return;
    container.text(Text(truncate(lines.join("\n"), 3_900)));
    lines.length = 0;
  };

  if (input.description || input.fields?.length)
    container.separator(Separator());

  if (input.description) lines.push(input.description);
  for (const field of input.fields ?? []) {
    if (field.block) {
      flushLines();
      container.text(
        Text(`**${field.label}**\n>>> ${truncate(field.value, 1_500)}`),
      );
    } else {
      lines.push(`**${field.label}:** ${truncate(field.value, 1_024)}`);
    }
  }
  flushLines();

  const timestamp = Math.floor(Date.now() / 1_000);
  container
    .separator(Separator())
    .text(Text(`-# ${guild.name} · <t:${timestamp}:F> · <t:${timestamp}:R>`));

  return container;
}

function plainDescription(input: ServerLogInput) {
  return truncate(
    [
      input.description,
      ...(input.fields ?? []).map((field) => `${field.label}: ${field.value}`),
    ]
      .filter(Boolean)
      .join("\n"),
    2_000,
  );
}

async function trySendWebhook(
  client: Client,
  guild: Guild,
  channelId: string,
  entry: WebhookEntry,
  payload: ReturnType<typeof v2>,
): Promise<"sent" | "stale" | "failed"> {
  try {
    const avatarURL = botAvatarUrl(client, guild);
    await entry.webhook.send({
      ...payload,
      username: WEBHOOK_NAME,
      ...(avatarURL ? { avatarURL } : {}),
      allowedMentions: { parse: [] },
      withComponents: true,
    });
    return "sent";
  } catch (error) {
    const code = discordErrorCode(error);
    if (code !== null && STALE_WEBHOOK_CODES.has(code)) {
      await deleteWebhookRecord(guild.id, channelId);
      return "stale";
    }
    warnOnce(
      client,
      guild.id,
      channelId,
      "webhook-send",
      { err: error },
      "Could not send server log through webhook; falling back to bot message",
    );
    return "failed";
  }
}

export async function sendServerLog(
  client: Client,
  guild: Guild,
  input: ServerLogInput,
  options: { reportFailure?: boolean } = {},
) {
  const config = await getConfig(guild.id);
  if (!config) return;
  const categoryKey = `${input.category[0]?.toUpperCase()}${input.category.slice(1)}`;
  if (!config[`log${categoryKey}Enabled`]) return;
  if (input.botAction && !config.logBotsEnabled) return;
  if (ignoredChannel(config, input.channelId)) return;
  if (ignoredMember(config, input.ignoredMember ?? null)) return;

  const channelId =
    (config[`log${categoryKey}ChannelId`] as string | null) ||
    config.logDefaultChannelId;
  if (!channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased() || !("send" in channel)) {
    if (options.reportFailure)
      throw new Error("The configured Discord log channel is unavailable");
    return;
  }

  const payload = v2(buildLogContainer(guild, input));
  let delivered = false;

  let webhookEntry = await getWebhookEntry(guild.id, channelId).catch(
    () => null,
  );
  let webhookSendFailed = false;
  if (webhookEntry) {
    const result = await trySendWebhook(
      client,
      guild,
      channelId,
      webhookEntry,
      payload,
    );
    if (result === "sent") delivered = true;
    else if (result === "stale") webhookEntry = null;
    else webhookSendFailed = true;
  }

  if (!delivered && !webhookSendFailed && !webhookEntry) {
    const retryAt = webhookCreateCooldown.get(webhookKey(guild.id, channelId));
    if (!retryAt || retryAt <= Date.now()) {
      if (isWebhookChannel(channel)) {
        const bot =
          guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
        if (
          bot &&
          channel.permissionsFor(bot)?.has(PermissionFlagsBits.ManageWebhooks)
        ) {
          try {
            const created = await createLogWebhook(client, guild, channel);
            if (created) {
              const result = await trySendWebhook(
                client,
                guild,
                channelId,
                created,
                payload,
              );
              if (result === "sent") delivered = true;
            } else {
              webhookCreateCooldown.set(
                webhookKey(guild.id, channelId),
                Date.now() + 5 * 60 * 1000,
              );
            }
          } catch (error) {
            webhookCreateCooldown.set(
              webhookKey(guild.id, channelId),
              Date.now() + 5 * 60 * 1000,
            );
            warnOnce(
              client,
              guild.id,
              channelId,
              "webhook-create",
              { err: error },
              "Could not create server log webhook; falling back to bot message",
            );
          }
        }
      }
    }
  }

  if (!delivered) {
    const bot = guild.members.me;
    if (
      bot &&
      !channel
        .permissionsFor(bot)
        ?.has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
        ])
    ) {
      warnOnce(
        client,
        guild.id,
        channelId,
        "permissions",
        { category: input.category },
        "Server log channel permissions are missing",
      );
      if (options.reportFailure)
        throw new Error("Server log channel permissions are missing");
      return;
    }

    try {
      await channel.send(payload);
    } catch (error) {
      warnOnce(
        client,
        guild.id,
        channelId,
        "send",
        { err: error, category: input.category },
        "Could not send server log",
      );
      if (options.reportFailure) throw error;
      return;
    }
  }

  await prisma.guildLogEvent
    .create({
      data: {
        guildId: guild.id,
        category: input.category,
        title: input.title,
        metadata: {
          description: plainDescription(input),
          action: input.action,
          fields: input.fields ?? [],
          actorId: input.actorId ?? null,
          targetId: input.targetId ?? null,
          channelId: input.channelId ?? null,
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
