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
import { ensureLogWebhook, invalidateLogConfig } from "@/libs/ServerLogging";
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

const MAX_ANALYTICS_DAYS = 1095;
const DEFAULT_ANALYTICS_DAYS = 365;
const DAY_MS = 86_400_000;

export function isValidAnalyticsRetentionDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_ANALYTICS_DAYS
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
      webhooksCreated: number;
      webhooksReused: number;
      webhooksFailed: number;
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
              PermissionFlagsBits.ManageWebhooks,
            ],
          },
        ];
    let channelsCreated = 0;
    let channelsReused = 0;
    let webhooksCreated = 0;
    let webhooksReused = 0;
    let webhooksFailed = 0;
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

        const webhook = await ensureLogWebhook(guild, channel);
        if (webhook === "created") webhooksCreated++;
        else if (webhook === "reused") webhooksReused++;
        else if (webhook === "failed") webhooksFailed++;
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
      webhooksCreated,
      webhooksReused,
      webhooksFailed,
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
    const [config, webhooks] = await Promise.all([
      prisma.guildConfig.findUnique({ where: { guildId: guild.id } }),
      prisma.guildLogWebhook.findMany({
        where: { guildId: guild.id },
        select: { channelId: true },
      }),
    ]);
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
      webhookChannelIds: webhooks.map((webhook) => webhook.channelId),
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
      retentionDays: config?.analyticsRetentionDays ?? DEFAULT_ANALYTICS_DAYS,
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

type ActivityCounts = {
  joins: number;
  leaves: number;
  messages: number;
  deletedMessages: number;
  voiceJoins: number;
  voiceSeconds: number;
  commands: number;
  inviteJoins: number;
  moderationActions: number;
  verifications: number;
};

type ActivityRow = ActivityCounts & {
  date: string | null;
  messageAuthors: number;
};

type RankingRow = {
  kind: "text" | "voice" | "command" | "invite";
  key: string;
  count: number;
};

const noActivity: ActivityCounts = {
  joins: 0,
  leaves: 0,
  messages: 0,
  deletedMessages: 0,
  voiceJoins: 0,
  voiceSeconds: 0,
  commands: 0,
  inviteJoins: 0,
  moderationActions: 0,
  verifications: 0,
};

export async function guildAnalyticsSummary(
  guild: Guild,
  body: Body,
): Promise<Result> {
  const range = str(body.range || "7d");
  const requestedDays = /^([1-9]\d{0,3})d$/.exec(range)?.[1];
  if (range !== "all" && !isValidAnalyticsRetentionDays(Number(requestedDays)))
    return fail(400, "Range must be between 1d and 1095d, or all");

  const config = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
    select: { analyticsEnabled: true, analyticsRetentionDays: true },
  });
  const retentionDays = isValidAnalyticsRetentionDays(
    config?.analyticsRetentionDays,
  )
    ? config.analyticsRetentionDays
    : DEFAULT_ANALYTICS_DAYS;
  const days =
    range === "all"
      ? retentionDays
      : Math.min(Number(requestedDays), retentionDays);
  const now = new Date();
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const from = new Date(today - (days - 1) * DAY_MS);
  const endDate = now.toISOString().slice(0, 10);
  const window = {
    range,
    days,
    retentionDays,
    fromDate: from.toISOString().slice(0, 10),
    endDate,
  };
  if (config?.analyticsEnabled === false)
    return okay({
      ...window,
      enabled: false,
      firstRecordedDate: null,
      totals: { ...noActivity, messageAuthors: 0 },
      joins: [],
      leaves: [],
      netGrowth: [],
      messagesPerDay: [],
      voiceHoursPerDay: [],
      activity: [],
      topChannels: [],
      topVoiceChannels: [],
      topCommands: [],
      topInviters: [],
    });

  // GuildEvent timestamps are stored in UTC. Group in Postgres so long ranges
  // return a bounded set of dated rows and rankings.
  const [activity, rankings] = await Promise.all([
    prisma.$queryRaw<ActivityRow[]>`
      SELECT
        "createdAt"::date::text AS date,
        COUNT(*) FILTER (WHERE type = 'member_join')::float8 AS joins,
        COUNT(*) FILTER (WHERE type = 'member_leave')::float8 AS leaves,
        COALESCE(SUM(CASE WHEN metadata->>'count' ~ '^[0-9]{1,12}$'
          THEN (metadata->>'count')::float8 ELSE 1 END)
          FILTER (WHERE type = 'message_create'), 0) AS messages,
        COALESCE(SUM(CASE WHEN metadata->>'count' ~ '^[0-9]{1,12}$'
          THEN (metadata->>'count')::float8 ELSE 1 END)
          FILTER (WHERE type = 'message_delete'), 0) AS "deletedMessages",
        COUNT(*) FILTER (WHERE type = 'voice_join')::float8 AS "voiceJoins",
        COALESCE(SUM(CASE WHEN metadata->>'durationSeconds' ~ '^[0-9]{1,12}([.][0-9]+)?$'
          THEN (metadata->>'durationSeconds')::float8 ELSE 0 END)
          FILTER (WHERE type = 'voice_leave'), 0) AS "voiceSeconds",
        COUNT(*) FILTER (WHERE type = 'command_used')::float8 AS commands,
        COUNT(*) FILTER (WHERE type = 'invite_use')::float8 AS "inviteJoins",
        COUNT(*) FILTER (WHERE type = 'moderation_action')::float8 AS "moderationActions",
        COUNT(*) FILTER (WHERE type = 'role_assigned' AND metadata->>'flow' = 'verification')::float8 AS verifications,
        COUNT(DISTINCT "actorId") FILTER (WHERE type = 'message_create')::float8 AS "messageAuthors"
      FROM "GuildEvent"
      WHERE "guildId" = ${guild.id} AND "createdAt" >= ${from} AND "createdAt" <= ${now}
        AND type IN ('member_join', 'member_leave', 'message_create', 'message_delete', 'voice_join',
          'voice_leave', 'command_used', 'invite_use', 'moderation_action', 'role_assigned')
      GROUP BY GROUPING SETS (("createdAt"::date), ())
      ORDER BY "createdAt"::date ASC NULLS LAST
    `,
    prisma.$queryRaw<RankingRow[]>`
      WITH events AS (
        SELECT
          CASE type
            WHEN 'message_create' THEN 'text'
            WHEN 'voice_leave' THEN 'voice'
            WHEN 'command_used' THEN 'command'
            WHEN 'invite_use' THEN 'invite'
          END AS kind,
          CASE type
            WHEN 'command_used' THEN COALESCE(NULLIF(metadata->>'command', ''), 'unknown')
            WHEN 'invite_use' THEN "actorId"
            ELSE "channelId"
          END AS key,
          CASE
            WHEN type = 'message_create' AND metadata->>'count' ~ '^[0-9]{1,12}$'
              THEN (metadata->>'count')::float8
            WHEN type = 'voice_leave' THEN
              CASE WHEN metadata->>'durationSeconds' ~ '^[0-9]{1,12}([.][0-9]+)?$'
                THEN (metadata->>'durationSeconds')::float8 ELSE 0 END
            ELSE 1
          END AS amount
        FROM "GuildEvent"
        WHERE "guildId" = ${guild.id} AND "createdAt" >= ${from} AND "createdAt" <= ${now}
          AND type IN ('message_create', 'voice_leave', 'command_used', 'invite_use')
      ),
      ranked AS (
        SELECT kind, key, SUM(amount) AS count,
          ROW_NUMBER() OVER (PARTITION BY kind ORDER BY SUM(amount) DESC, key) AS rank
        FROM events
        WHERE key IS NOT NULL AND amount > 0
        GROUP BY kind, key
      )
      SELECT kind, key, count FROM ranked WHERE rank <= 10 ORDER BY kind, rank
    `,
  ]);

  const { date: _date, ...totals } = activity.find(
    (row) => row.date === null,
  ) ?? {
    ...noActivity,
    date: null,
    messageAuthors: 0,
  };
  const dated = new Map(
    activity.flatMap((row) => (row.date ? [[row.date, row] as const] : [])),
  );
  let net = 0;
  const rows = Array.from({ length: days }, (_, index) => {
    const date = new Date(from.getTime() + index * DAY_MS)
      .toISOString()
      .slice(0, 10);
    const row = dated.get(date) ?? noActivity;
    net += row.joins - row.leaves;
    return { ...row, date, net };
  });
  const channelName = (id: string) => guild.channels.cache.get(id)?.name;
  return okay({
    ...window,
    enabled: true,
    firstRecordedDate: dated.keys().next().value ?? null,
    totals,
    joins: rows.map(({ date, joins }) => ({ date, value: joins })),
    leaves: rows.map(({ date, leaves }) => ({ date, value: leaves })),
    netGrowth: rows.map(({ date, net }) => ({ date, value: net })),
    messagesPerDay: rows.map(({ date, messages }) => ({
      date,
      value: messages,
    })),
    voiceHoursPerDay: rows.map(({ date, voiceSeconds }) => ({
      date,
      value: Number((voiceSeconds / 3600).toFixed(2)),
    })),
    activity: rows.map(
      ({
        date,
        deletedMessages,
        voiceJoins,
        voiceSeconds,
        commands,
        inviteJoins,
        moderationActions,
        verifications,
      }) => ({
        date,
        deletedMessages,
        voiceJoins,
        voiceSeconds,
        commands,
        inviteJoins,
        moderationActions,
        verifications,
      }),
    ),
    topChannels: rankings
      .filter(({ kind }) => kind === "text")
      .map(({ key, count }) => ({
        channelId: key,
        channelName: channelName(key),
        count,
      })),
    topVoiceChannels: rankings
      .filter(({ kind }) => kind === "voice")
      .map(({ key, count }) => ({
        channelId: key,
        channelName: channelName(key),
        seconds: count,
      })),
    topCommands: rankings
      .filter(({ kind }) => kind === "command")
      .map(({ key, count }) => ({
        command: key,
        count,
      })),
    topInviters: rankings
      .filter(({ kind }) => kind === "invite")
      .map(({ key, count }) => ({
        userId: key,
        displayName: guild.members.cache.get(key)?.displayName,
        count,
      })),
  });
}
