import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  type Guild,
} from "discord.js";
import prisma from "@/libs/Prisma";
import {
  fail,
  okay,
  str,
  type Body,
  type Result,
} from "../http/private-response";
import { invalidateLogConfig } from "@/libs/ServerLogging";
import { invalidateGuildData } from "./guild-data";
import { withModerationLock } from "@/utils/moderationLocks";

const categories = {
  messages: "Messages",
  members: "Members",
  moderation: "Moderation",
  channels: "Channels",
  roles: "Roles",
  server: "Server",
  voice: "Voice",
  invites: "Invites",
} as const;

type LogCategory = keyof typeof categories;

export function isValidAnalyticsRetentionDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 1095
  );
}

const logChannelNames: Record<LogCategory, string> = {
  messages: "messages",
  members: "members",
  moderation: "moderation",
  channels: "channels",
  roles: "roles",
  server: "server",
  voice: "voice",
  invites: "invites",
};

export function logChannelRouting(
  channelIds: Partial<Record<LogCategory, string>>,
) {
  const channelId = (category: LogCategory) => {
    const id = channelIds[category];
    if (!id) throw new Error(`Missing log channel for ${category}`);
    return id;
  };
  return {
    logMessagesEnabled: true,
    logMessagesChannelId: channelId("messages"),
    logMembersEnabled: true,
    logMembersChannelId: channelId("members"),
    logModerationEnabled: true,
    logModerationChannelId: channelId("moderation"),
    logChannelsEnabled: true,
    logChannelsChannelId: channelId("channels"),
    logRolesEnabled: true,
    logRolesChannelId: channelId("roles"),
    logServerEnabled: true,
    logServerChannelId: channelId("server"),
    logVoiceEnabled: true,
    logVoiceChannelId: channelId("voice"),
    logInvitesEnabled: true,
    logInvitesChannelId: channelId("invites"),
  };
}

type LogChannelRouting = ReturnType<typeof logChannelRouting>;

async function saveLogChannelRouting(
  guildId: string,
  updates: LogChannelRouting,
) {
  await prisma.guildConfig.upsert({
    where: { guildId },
    create: { guildId, ...updates },
    update: updates,
  });
}

export type LogSetupResult =
  | {
      ok: true;
      categoryId: string;
      channelsCreated: number;
      channelsReused: number;
      channels: Array<{ id: string; name: string }>;
    }
  | { ok: false; status: number; message: string };

export async function setupGuildLogChannels(
  guild: Guild,
  reason: string,
  persistRouting: (
    guildId: string,
    updates: LogChannelRouting,
  ) => Promise<void> = saveLogChannelRouting,
): Promise<LogSetupResult> {
  return withModerationLock(guild.id, guild.id, "logs-setup", async () => {
    const botMember =
      guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!botMember?.permissions.has(PermissionFlagsBits.ManageChannels))
      return {
        ok: false,
        status: 403,
        message:
          "Samy needs Manage Channels permission to set up log channels.",
      };

    const currentChannels = await guild.channels.fetch();
    let category = currentChannels.find(
      (channel) =>
        channel?.type === ChannelType.GuildCategory &&
        channel.name === "samy-logs",
    );
    const permissionOverwrites = category
      ? category.permissionOverwrites.cache.map(({ id, allow, deny }) => ({
          id,
          allow,
          deny,
        }))
      : [
          {
            id: guild.roles.everyone.id,
            deny: [PermissionFlagsBits.ViewChannel],
          },
          {
            id: botMember.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.EmbedLinks,
              PermissionFlagsBits.ReadMessageHistory,
            ],
          },
        ];
    let channelsCreated = 0;
    let channelsReused = 0;
    let categoryId: string | undefined;
    const channelIds: Partial<Record<LogCategory, string>> = {};
    const setupChannels: Array<{ id: string; name: string }> = [];

    try {
      category ??= await guild.channels.create({
        name: "samy-logs",
        type: ChannelType.GuildCategory,
        permissionOverwrites,
        reason: reason.slice(0, 512),
      });
      if (!category) throw new Error("The log category could not be created");
      const targetCategory = category;
      categoryId = targetCategory.id;

      for (const [key, name] of Object.entries(logChannelNames) as [
        LogCategory,
        string,
      ][]) {
        let channel = currentChannels.find(
          (item) =>
            item?.type === ChannelType.GuildText &&
            item.parentId === targetCategory.id &&
            item.name === name,
        );
        if (channel) {
          channelsReused++;
        } else {
          channel = await guild.channels.create({
            name,
            type: ChannelType.GuildText,
            parent: targetCategory.id,
            permissionOverwrites,
            topic: `Server activity logs: ${categories[key]}.`,
            reason: reason.slice(0, 512),
          });
          currentChannels.set(channel.id, channel);
          channelsCreated++;
        }
        channelIds[key] = channel.id;
        setupChannels.push({ id: channel.id, name: channel.name });
      }

      const updates = logChannelRouting(channelIds);
      await persistRouting(guild.id, updates);
    } catch (error) {
      if (error instanceof DiscordAPIError)
        return {
          ok: false,
          status: 502,
          message: `Discord could not finish setting up log channels. Any channels already created were left in place; run setup again to continue. (${error.message})`,
        };
      throw error;
    }

    invalidateLogConfig(guild.id);
    invalidateGuildData(guild);
    if (!categoryId) throw new Error("The log category could not be created");
    return {
      ok: true,
      categoryId,
      channelsCreated,
      channelsReused,
      channels: setupChannels,
    };
  });
}

export async function guildLogsSettings(
  guild: Guild,
  method: string,
  body: Body,
): Promise<Result> {
  if (method === "POST") {
    if (body.action !== "setup" || typeof body.reason !== "string")
      return fail(400, "Choose the log channel setup action");
    const result = await setupGuildLogChannels(guild, str(body.reason));
    return result.ok ? okay(result) : fail(result.status, result.message);
  }
  if (method === "GET") {
    const config = await prisma.guildConfig.findUnique({
      where: { guildId: guild.id },
    });
    const channels = [...(await guild.channels.fetch()).values()].flatMap(
      (channel) => {
        if (!channel || (channel as any).type === ChannelType.GuildCategory)
          return [];
        return [
          {
            id: (channel as any).id as string,
            name: (channel as any).name as string,
          },
        ];
      },
    );
    const roles = [...(await guild.roles.fetch()).values()].flatMap((role) =>
      role ? [{ id: role.id, name: role.name }] : [],
    );
    return okay({
      defaultChannelId: config?.logDefaultChannelId ?? null,
      botsEnabled: config?.logBotsEnabled ?? false,
      ignoredChannelIds: config?.logIgnoredChannelIds ?? [],
      ignoredRoleIds: config?.logIgnoredRoleIds ?? [],
      categories: Object.fromEntries(
        Object.keys(categories).map((category) => {
          const key = category.charAt(0).toUpperCase() + category.slice(1);
          return [
            category,
            {
              enabled: (config as any)?.[`log${key}Enabled`] ?? false,
              channelId: (config as any)?.[`log${key}ChannelId`] ?? null,
            },
          ];
        }),
      ),
      channels,
      roles,
    });
  }
  if (method !== "PATCH") return fail(405, "Method not allowed");
  const allowedChannels = new Set((await guild.channels.fetch()).keys());
  const allowedRoles = new Set((await guild.roles.fetch()).keys());
  const defaultChannelId = body.defaultChannelId;
  if (
    defaultChannelId !== undefined &&
    defaultChannelId !== null &&
    (typeof defaultChannelId !== "string" ||
      !allowedChannels.has(defaultChannelId))
  )
    return fail(400, "Choose a valid default log channel");
  if (typeof body.botsEnabled !== "boolean" && body.botsEnabled !== undefined)
    return fail(400, "Bots setting must be enabled or disabled");
  if (
    body.ignoredChannelIds !== undefined &&
    (!Array.isArray(body.ignoredChannelIds) ||
      (body.ignoredChannelIds as unknown[]).some(
        (id) => typeof id !== "string" || !allowedChannels.has(id),
      ))
  )
    return fail(400, "Choose valid ignored channels");
  if (
    body.ignoredRoleIds !== undefined &&
    (!Array.isArray(body.ignoredRoleIds) ||
      (body.ignoredRoleIds as unknown[]).some(
        (id) => typeof id !== "string" || !allowedRoles.has(id),
      ))
  )
    return fail(400, "Choose valid ignored roles");
  if (
    body.categories &&
    (typeof body.categories !== "object" || Array.isArray(body.categories))
  )
    return fail(400, "Invalid log categories");
  const data: any = {};
  if (defaultChannelId !== undefined)
    data.logDefaultChannelId = defaultChannelId;
  if (body.botsEnabled !== undefined) data.logBotsEnabled = body.botsEnabled;
  if (body.ignoredChannelIds !== undefined)
    data.logIgnoredChannelIds = body.ignoredChannelIds;
  if (body.ignoredRoleIds !== undefined)
    data.logIgnoredRoleIds = body.ignoredRoleIds;
  for (const category of Object.keys(categories)) {
    const setting = (body.categories as any)?.[category];
    if (setting === undefined) continue;
    if (
      !setting ||
      typeof setting !== "object" ||
      typeof setting.enabled !== "boolean"
    )
      return fail(400, "Invalid category setting");
    const key = category.charAt(0).toUpperCase() + category.slice(1);
    if (setting.channelId !== undefined && setting.channelId !== null) {
      const categoryChannelId = setting.channelId as unknown;
      if (
        typeof categoryChannelId !== "string" ||
        !allowedChannels.has(categoryChannelId)
      )
        return fail(400, "Choose a valid category channel");
    }
    data[`log${key}Enabled`] = setting.enabled;
    if (setting.channelId !== undefined)
      data[`log${key}ChannelId`] = setting.channelId;
  }
  await prisma.guildConfig.upsert({
    where: { guildId: guild.id },
    create: { guildId: guild.id, ...data },
    update: data,
  });
  invalidateLogConfig(guild.id);
  return guildLogsSettings(guild, "GET", body);
}

export async function guildRecentLogs(
  guildId: string,
  body: Body,
): Promise<Result> {
  const page = Math.max(1, Number(str(body.page || "1")) || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number(str(body.limit || "25")) || 25),
  );
  const category = str(body.category);
  const where: any = { guildId };
  if (category && Object.hasOwn(categories, category))
    where.category = category;
  const [items, total] = await Promise.all([
    prisma.guildLogEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.guildLogEvent.count({ where }),
  ]);
  return okay({
    items: items.map((item) => ({
      id: item.id,
      category: item.category,
      title: item.title,
      metadata: item.metadata,
      createdAt: item.createdAt.toISOString(),
    })),
    page,
    limit,
    total,
  });
}

export async function guildInviteStats(guildId: string): Promise<Result> {
  const rows = await prisma.guildInviteJoin.findMany({
    where: { guildId },
    orderBy: { joinedAt: "desc" },
  });
  const inviter = new Map<
    string,
    {
      inviterId: string | null;
      totalJoins: number;
      stillInServer: number;
      left: number;
    }
  >();
  for (const row of rows) {
    const key = row.inviterId ?? "unknown";
    const entry = inviter.get(key) ?? {
      inviterId: row.inviterId,
      totalJoins: 0,
      stillInServer: 0,
      left: 0,
    };
    entry.totalJoins++;
    if (row.fake) continue;
    if (row.leftAt) entry.left++;
    else entry.stillInServer++;
    inviter.set(key, entry);
  }
  const recent = rows.slice(0, 50).map((row) => ({
    id: row.id,
    inviteCode: row.inviteCode,
    inviterId: row.inviterId,
    joinerId: row.joinerId,
    joinedAt: row.joinedAt.toISOString(),
    leftAt: row.leftAt?.toISOString() ?? null,
    fake: row.fake,
  }));
  return okay({
    leaderboard: [...inviter.values()].sort(
      (a, b) =>
        b.stillInServer - a.stillInServer || b.totalJoins - a.totalJoins,
    ),
    recent,
  });
}

export async function guildAnalyticsSettings(
  guild: Guild,
  method: string,
  body: Body,
): Promise<Result> {
  if (method === "GET") {
    const config = await prisma.guildConfig.findUnique({
      where: { guildId: guild.id },
    });
    return okay({
      enabled: config?.analyticsEnabled ?? true,
      retentionDays: config?.analyticsRetentionDays ?? 365,
      fakeJoinWindowMinutes: config?.fakeJoinWindowMinutes ?? 10,
    });
  }
  if (typeof body.enabled !== "boolean")
    return fail(400, "Analytics enabled must be true or false");
  if (
    body.retentionDays !== undefined &&
    !isValidAnalyticsRetentionDays(body.retentionDays)
  )
    return fail(400, "Retention must be between 1 and 1095 days (3 years)");
  if (
    body.fakeJoinWindowMinutes !== undefined &&
    (typeof body.fakeJoinWindowMinutes !== "number" ||
      !Number.isInteger(body.fakeJoinWindowMinutes) ||
      body.fakeJoinWindowMinutes < 1 ||
      body.fakeJoinWindowMinutes > 1440)
  )
    return fail(400, "Fake join window must be between 1 and 1440 minutes");
  await prisma.guildConfig.upsert({
    where: { guildId: guild.id },
    create: {
      guildId: guild.id,
      analyticsEnabled: body.enabled,
      ...(body.retentionDays !== undefined
        ? { analyticsRetentionDays: body.retentionDays }
        : {}),
      ...(body.fakeJoinWindowMinutes !== undefined
        ? { fakeJoinWindowMinutes: body.fakeJoinWindowMinutes }
        : {}),
    },
    update: {
      analyticsEnabled: body.enabled,
      ...(body.retentionDays !== undefined
        ? { analyticsRetentionDays: body.retentionDays }
        : {}),
      ...(body.fakeJoinWindowMinutes !== undefined
        ? { fakeJoinWindowMinutes: body.fakeJoinWindowMinutes }
        : {}),
    },
  });
  return guildAnalyticsSettings(guild, "GET", body);
}

export async function guildAnalyticsSummary(
  guild: Guild,
  body: Body,
): Promise<Result> {
  const range = str(body.range || "7d");
  if (!["7d", "30d", "90d"].includes(range))
    return fail(400, "Range must be 7d, 30d, or 90d");
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
    select: { analyticsEnabled: true },
  });
  if (config?.analyticsEnabled === false)
    return okay({
      enabled: false,
      range,
      joins: [],
      leaves: [],
      netGrowth: [],
      messagesPerDay: [],
      voiceHoursPerDay: [],
      topChannels: [],
      topCommands: [],
      topInviters: [],
    });

  const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  const from = new Date(Date.now() - days * 86_400_000);
  const events = await prisma.guildEvent.findMany({
    where: { guildId: guild.id, createdAt: { gte: from } },
    orderBy: { createdAt: "asc" },
  });
  const daily = new Map<
    string,
    {
      date: string;
      joins: number;
      leaves: number;
      messages: number;
      voiceSeconds: number;
    }
  >();
  const channels = new Map<string, number>();
  const commands = new Map<string, number>();
  const inviters = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const date = new Date(from.getTime() + i * 86_400_000)
      .toISOString()
      .slice(0, 10);
    daily.set(date, {
      date,
      joins: 0,
      leaves: 0,
      messages: 0,
      voiceSeconds: 0,
    });
  }
  for (const event of events) {
    const date = event.createdAt.toISOString().slice(0, 10);
    const row = daily.get(date);
    if (!row) continue;
    if (event.type === "member_join") row.joins++;
    if (event.type === "member_leave") row.leaves++;
    if (event.type === "message_create")
      row.messages += Number((event.metadata as any)?.count ?? 1);
    if (event.type === "voice_leave")
      row.voiceSeconds += Number((event.metadata as any)?.durationSeconds ?? 0);
    if (event.type === "message_create" && event.channelId)
      channels.set(event.channelId, (channels.get(event.channelId) ?? 0) + 1);
    if (event.type === "command_used") {
      const command = String((event.metadata as any)?.command ?? "unknown");
      commands.set(command, (commands.get(command) ?? 0) + 1);
    }
    if (event.type === "invite_use" && event.actorId)
      inviters.set(event.actorId, (inviters.get(event.actorId) ?? 0) + 1);
  }
  const rows = [...daily.values()];
  let net = 0;
  const netGrowth = rows.map((row) => {
    net += row.joins - row.leaves;
    return { date: row.date, value: net };
  });
  return okay({
    enabled: true,
    range,
    joins: rows.map(({ date, joins }) => ({ date, value: joins })),
    leaves: rows.map(({ date, leaves }) => ({ date, value: leaves })),
    netGrowth,
    messagesPerDay: rows.map(({ date, messages }) => ({
      date,
      value: messages,
    })),
    voiceHoursPerDay: rows.map(({ date, voiceSeconds }) => ({
      date,
      value: Number((voiceSeconds / 3600).toFixed(2)),
    })),
    topChannels: [...channels.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([channelId, count]) => ({ channelId, count })),
    topCommands: [...commands.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([command, count]) => ({ command, count })),
    topInviters: [...inviters.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([userId, count]) => ({ userId, count })),
  });
}
