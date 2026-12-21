import {
  ChannelType,
  DiscordAPIError,
  OverwriteType,
  PermissionFlagsBits,
  type Guild,
} from "discord.js";
import { z } from "zod";
import { fail, okay, snowflake, type Body } from "@/api/http/private-response";
import prisma from "@/libs/Prisma";
import type { GuildConfig, Prisma } from "@/libs/prisma/client";

const select = { reportsEnabled: true, reportChannelId: true } as const;
const patch = z.strictObject({
  reportsEnabled: z.boolean().optional(),
  reportChannelId: z
    .string()
    .regex(/^\d{15,22}$/)
    .nullable()
    .optional(),
});

export function reportSettings(
  row: Pick<GuildConfig, keyof typeof select> | null,
) {
  return {
    reportsEnabled: row?.reportsEnabled ?? false,
    reportChannelId: row?.reportChannelId ?? null,
  };
}

export async function readReportSettings(
  guildId: string,
  db: Prisma.TransactionClient = prisma,
) {
  return reportSettings(
    await db.guildConfig.findUnique({ where: { guildId }, select }),
  );
}

export async function lockReports(
  tx: Prisma.TransactionClient,
  guildId: string,
) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('message-reports'), hashtext(${guildId}))`;
}

const channelPermissions = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
];

export async function writableReportsChannel(guild: Guild, channelId: string) {
  try {
    const [channel, bot] = await Promise.all([
      guild.channels.fetch(channelId, { force: true }),
      guild.members.fetchMe({ force: true }),
    ]);
    if (
      channel?.type === ChannelType.GuildText &&
      channel.permissionsFor(bot).has(channelPermissions)
    )
      return channel;
  } catch (error) {
    if (!(
      error instanceof DiscordAPIError && [403, 404].includes(error.status)
    ))
      throw error;
  }
  return null;
}

export async function updateReportSettings(guild: Guild, input: unknown) {
  const parsed = patch.safeParse(input);
  if (!parsed.success || !Object.keys(parsed.data).length)
    return fail(400, "Choose valid report settings.");
  const changes = parsed.data;
  // Resolve Discord permissions before opening the database transaction.
  const previous = await readReportSettings(guild.id);
  const proposed = { ...previous, ...changes };
  const validateChannel =
    proposed.reportsEnabled || typeof changes.reportChannelId === "string";
  if (
    validateChannel &&
    (!proposed.reportChannelId ||
      !(await writableReportsChannel(guild, proposed.reportChannelId)))
  )
    return fail(400, "Choose a text channel where Samy can post reports.");
  return prisma.$transaction(async (tx) => {
    await lockReports(tx, guild.id);
    const current = await readReportSettings(guild.id, tx);
    if (
      current.reportsEnabled !== previous.reportsEnabled ||
      current.reportChannelId !== previous.reportChannelId
    )
      return fail(
        409,
        "Report settings changed. Refresh the dashboard and try again.",
      );
    await tx.guildConfig.upsert({
      where: { guildId: guild.id },
      create: { guildId: guild.id, ...proposed },
      update: proposed,
    });
  });
}

export async function reportsSetup(guild: Guild, body: Body) {
  if (body.action === "test") {
    const { reportChannelId } = await readReportSettings(guild.id);
    const channel = reportChannelId
      ? await writableReportsChannel(guild, reportChannelId)
      : null;
    if (!channel)
      return fail(
        400,
        "Save a text channel where Samy can post reports first.",
      );
    try {
      await channel.send({
        content:
          "This is a test notice from Samy. New message reports will appear in this channel.",
        allowedMentions: { parse: [] },
      });
      return okay({ channelId: channel.id });
    } catch (error) {
      if (!(
        error instanceof DiscordAPIError && [403, 404].includes(error.status)
      ))
        throw error;
      return fail(
        400,
        "Samy could not post in the saved reports channel. Check its permissions.",
      );
    }
  }

  if (body.action !== "create")
    return fail(400, "Choose a report setup action.");
  const roleIds = body.roleIds;
  if (
    !Array.isArray(roleIds) ||
    roleIds.length > 20 ||
    !roleIds.every(snowflake)
  )
    return fail(400, "Choose up to 20 moderator roles.");
  const [roles, bot] = await Promise.all([
    guild.roles.fetch(),
    guild.members.fetchMe({ force: true }),
  ]);
  const moderatorRoles = [...new Set(roleIds as string[])];
  if (moderatorRoles.some((id) => id === guild.id || !roles.has(id)))
    return fail(400, "Choose existing moderator roles besides @everyone.");
  if (!bot.permissions.has(PermissionFlagsBits.ManageChannels))
    return fail(
      403,
      "Samy needs Manage Channels to create the reports channel.",
    );
  try {
    const channel = await guild.channels.create({
      name: "reports",
      type: ChannelType.GuildText,
      reason: "Message report setup from Samy dashboard",
      permissionOverwrites: [
        {
          id: guild.id,
          type: OverwriteType.Role,
          deny: [PermissionFlagsBits.ViewChannel],
        },
        { id: bot.id, type: OverwriteType.Member, allow: channelPermissions },
        ...moderatorRoles.map((id) => ({
          id,
          type: OverwriteType.Role,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.ManageMessages,
          ],
        })),
      ],
    });
    return okay({
      channel: { id: channel.id, name: channel.name, canSend: true },
    });
  } catch (error) {
    if (!(
      error instanceof DiscordAPIError && [400, 403, 404].includes(error.status)
    ))
      throw error;
    return fail(
      400,
      "Samy could not create the private reports channel. Check its permissions and the selected roles.",
    );
  }
}
