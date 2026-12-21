import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  DiscordAPIError,
  escapeMarkdown,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  TextInputStyle,
  type Guild,
  type GuildMember,
} from "discord.js";
import type Client from "@/classes/Client";
import type { Interaction } from "@/classes/Interaction";
import prisma from "@/libs/Prisma";
import { accessibleGuildChannel, channelPermissionsFor, hasModerationPermission } from "@/utils/moderationAccess";
import { snowflake } from "@/api/http/private-response";
import { readReportSettings, writableReportsChannel } from "./settings";
import {
  acceptReport,
  reportExpiry,
  reporterKey,
  reportReasons,
} from "./store";

export const reportCommandName = "Report Message";

const pageSize = 3;
const allowedMentions = { parse: [] as [] };
const unavailable = "Message reporting is unavailable in this server.";
const noAccess = "You don’t have access to this report.";
const sourcePermissions = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
];
const deleteLeaseMs = 2 * 60_000;

function isDiscordError(error: unknown, ...codes: number[]) {
  return error instanceof DiscordAPIError && codes.includes(Number(error.code));
}

function reply(interaction: Interaction, content: string) {
  return interaction.reply({ content, ephemeral: true, allowedMentions });
}

async function sourceFor(guild: Guild, channelId: string, member: GuildMember) {
  const access = await accessibleGuildChannel(guild, channelId, member, sourcePermissions);
  return access?.channel.isTextBased() ? access.channel : null;
}

export async function openMessageReport(interaction: Interaction) {
  if (!interaction.isMessageContextMenuCommand()) return;
  const { guild, user, targetMessage } = interaction;
  if (
    !guild ||
    user.bot ||
    targetMessage.guildId !== guild.id ||
    !process.env.WEBSITE_API_SECRET
  )
    return reply(interaction, unavailable);
  const settings = await readReportSettings(guild.id);
  if (!settings.reportsEnabled || !settings.reportChannelId)
    return reply(interaction, unavailable);

  await interaction.showModal({
    title: reportCommandName,
    custom_id: `message-report:submit:${user.id}.${targetMessage.channelId}.${targetMessage.id}`,
    components: [
      {
        type: ComponentType.Label,
        label: "Reason",
        component: {
          type: ComponentType.StringSelect,
          custom_id: "reason",
          options: reportReasons.map((reason) => ({
            label: reason,
            value: reason,
          })),
          required: true,
        },
      },
      {
        type: ComponentType.Label,
        label: "Details (optional)",
        component: {
          type: ComponentType.TextInput,
          custom_id: "details",
          style: TextInputStyle.Paragraph,
          max_length: 500,
          required: false,
        },
      },
    ],
  });
}

function reportButton(
  action: "view" | "dismiss" | "delete",
  id: string,
  label: string,
  style: ButtonStyle,
  page = 0,
) {
  return new ButtonBuilder({
    custom_id: `message-report:${action}:${id}.${page}`,
    label,
    style,
  });
}

export async function submitMessageReport(
  client: Client,
  interaction: Interaction,
  target?: string,
) {
  if (!interaction.isModal()) return;
  const { guild, user } = interaction;
  const [reporterId, sourceChannelId, messageId] = target?.split(".") ?? [];
  const secret = process.env.WEBSITE_API_SECRET;
  if (
    !guild ||
    user.bot ||
    !secret ||
    reporterId !== user.id ||
    !snowflake(sourceChannelId) ||
    !snowflake(messageId)
  )
    return reply(interaction, unavailable);

  await interaction.defer(true);
  const reason: unknown = interaction.fields.getStringSelectValues("reason")[0];
  const details = interaction.getModalValue("details")?.trim() || null;
  if (
    typeof reason !== "string" ||
    !reportReasons.some((option) => option === reason) ||
    (details && details.length > 500)
  )
    return reply(
      interaction,
      "Choose a reason and keep details under 500 characters.",
    );

  const settings = await readReportSettings(guild.id);
  if (!settings.reportsEnabled || !settings.reportChannelId)
    return reply(interaction, unavailable);
  const [member, channel] = await Promise.all([
    guild.members.fetch({ user: user.id, force: true }),
    writableReportsChannel(guild, settings.reportChannelId),
  ]);
  if (!channel) return reply(interaction, unavailable);
  const source = await sourceFor(guild, sourceChannelId as string, member);
  if (!source)
    return reply(interaction, "The original message is unavailable.");
  try {
    await source.messages.fetch({
      message: messageId as string,
      force: true,
      cache: false,
    });
  } catch (error) {
    if (error instanceof DiscordAPIError && [403, 404].includes(error.status))
      return reply(interaction, "The original message is unavailable.");
    throw error;
  }

  const accepted = await acceptReport({
    guildId: guild.id,
    sourceChannelId: source.id,
    messageId: messageId as string,
    reportChannelId: channel.id,
    reporter: reporterKey(secret, guild.id, user.id),
    reason,
    details,
  });
  if (!accepted.report) return reply(interaction, accepted.error);
  const { report, sendNotice } = accepted;
  if (!sendNotice && report.notice !== "SENT")
    return reply(
      interaction,
      "Report recorded. Samy is confirming delivery of the moderator notice.",
    );
  if (sendNotice) {
    try {
      await channel.send({
        content: "A message was reported.",
        allowedMentions,
        nonce: `r${report.id}`,
        enforceNonce: true,
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            reportButton("view", report.id, "View report", ButtonStyle.Primary),
          ),
        ],
      });
    } catch (error) {
      if (
        error instanceof DiscordAPIError &&
        [400, 403, 404].includes(error.status)
      ) {
        await prisma.messageReport.updateMany({
          where: { id: report.id },
          data: { notice: "PENDING" },
        });
        return reply(
          interaction,
          "Your report was recorded, but Samy couldn’t send its notice. Try again later.",
        );
      }
      client.logger.warn(
        { reportId: report.id },
        "Could not confirm report notice delivery",
      );
      return reply(
        interaction,
        "Your report was recorded. Samy couldn’t confirm delivery of the moderator notice.",
      );
    }
    await prisma.messageReport.updateMany({
      where: { id: report.id },
      data: { notice: "SENT" },
    });
  }
  return reply(interaction, "Message reported.");
}

async function deleteReportedMessage(
  source: NonNullable<Awaited<ReturnType<typeof sourceFor>>>,
  reportId: string,
  messageId: string,
) {
  const claim = crypto.randomUUID();
  const now = new Date();
  const claimed = await prisma.messageReport.updateMany({
    where: {
      id: reportId,
      expiresAt: { gt: now },
      OR: [
        { status: "OPEN" },
        { status: "DELETING", deleteClaimUntil: { lte: now } },
      ],
    },
    data: {
      status: "DELETING",
      deleteClaim: claim,
      deleteClaimUntil: new Date(now.getTime() + deleteLeaseMs),
    },
  });
  if (!claimed.count)
    return "This report is being handled or was already resolved.";

  let removed = false;
  try {
    await source.messages.delete(messageId);
    removed = true;
  } catch (error) {
    if (isDiscordError(error, RESTJSONErrorCodes.UnknownMessage))
      removed = true;
    else if (
      !isDiscordError(
        error,
        RESTJSONErrorCodes.MissingAccess,
        RESTJSONErrorCodes.MissingPermissions,
      )
    )
      return "Samy couldn’t confirm whether the message was deleted. Try again in two minutes.";
  }
  await prisma.messageReport.updateMany({
    where: { id: reportId, status: "DELETING", deleteClaim: claim },
    data: {
      status: removed ? "REMOVED" : "OPEN",
      ...(removed && { expiresAt: reportExpiry() }),
      deleteClaim: null,
      deleteClaimUntil: null,
    },
  });
  return removed
    ? "Reported message removed."
    : "Samy can’t delete the original message. The report is still open.";
}

export async function moderateMessageReport(
  client: Client,
  interaction: Interaction,
  action: "view" | "dismiss" | "delete",
  target?: string,
) {
  if (!interaction.isButton()) return;
  const { guild, channelId, memberPermissions, message, user } = interaction;
  const [id, rawPage = "0"] = target?.split(".") ?? [];
  const page = Number(rawPage);
  if (
    !guild ||
    !id ||
    !/^[a-f0-9]{24}$/.test(id) ||
    !Number.isInteger(page) ||
    page < 0 ||
    page > 1_000_000 ||
    message.author.id !== client.user?.id ||
    (!message.flags.has(MessageFlags.Ephemeral) &&
      (action !== "view" || page !== 0)) ||
    !memberPermissions?.has(PermissionFlagsBits.ViewChannel)
  )
    return reply(interaction, noAccess);

  await interaction.defer(true);
  const member = await guild.members.fetch({ user: user.id, force: true });
  if (!(await hasModerationPermission(
    { guild, guildId: guild.id, member, memberPermissions },
    PermissionFlagsBits.ManageMessages,
    true,
  ))) return reply(interaction, noAccess);
  const report = await prisma.messageReport.findFirst({
    where: {
      id,
      guildId: guild.id,
      reportChannelId: channelId,
      expiresAt: { gt: new Date() },
    },
  });
  if (!report) return reply(interaction, "This report has expired.");
  const source = await sourceFor(guild, report.sourceChannelId, member);
  if (!source) return reply(interaction, noAccess);

  if (action === "delete") {
    if (!(await hasModerationPermission(
      { guild, guildId: guild.id, member, memberPermissions: source.permissionsFor(member) },
      PermissionFlagsBits.ManageMessages,
      true,
    ))) return reply(
      interaction,
      "You need Manage Messages in the original channel or a Moderator Role to delete the message.",
    );
    const bot = await guild.members.fetchMe();
    if (!(await channelPermissionsFor(source, bot, [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ManageMessages,
    ]))) return reply(interaction, "Samy needs access and Manage Messages in the original channel.");
  }

  if (report.notice !== "SENT")
    await prisma.messageReport.updateMany({
      where: { id, notice: "SENDING" },
      data: { notice: "SENT" },
    });
  if (report.status === "DISMISSED" || report.status === "REMOVED")
    return reply(
      interaction,
      report.status === "DISMISSED"
        ? "This report was dismissed."
        : "The reported message was removed.",
    );
  if (
    report.status === "DELETING" &&
    report.deleteClaimUntil &&
    report.deleteClaimUntil > new Date()
  )
    return reply(interaction, "A moderator is removing this message.");

  if (action === "delete")
    return reply(interaction, await deleteReportedMessage(source, id, report.messageId));
  if (action === "dismiss") {
    const result = await prisma.messageReport.updateMany({
      where: { id, status: "OPEN", expiresAt: { gt: new Date() } },
      data: { status: "DISMISSED", expiresAt: reportExpiry() },
    });
    return reply(
      interaction,
      result.count
        ? "Report dismissed."
        : "Deletion was already started or the report was resolved.",
    );
  }

  const submissions = await prisma.messageReportSubmission.findMany({
    where: { reportId: id },
    select: { reason: true, details: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { reporter: "asc" }],
    skip: page * pageSize,
    take: pageSize + 1,
  });
  const link = `https://discord.com/channels/${guild.id}/${source.id}/${report.messageId}`;
  const summary = submissions
    .slice(0, pageSize)
    .map(({ reason, details }) =>
      details ? `**${reason}**\n${escapeMarkdown(details)}` : `**${reason}**`,
    )
    .join("\n\n");
  const controls = new ActionRowBuilder<ButtonBuilder>().addComponents(
    reportButton(
      "dismiss",
      id,
      "Dismiss report",
      ButtonStyle.Secondary,
    ).setDisabled(report.status !== "OPEN"),
    reportButton("delete", id, "Delete message", ButtonStyle.Danger),
  );
  const navigation = new ActionRowBuilder<ButtonBuilder>();
  if (page > 0)
    navigation.addComponents(
      reportButton("view", id, "Previous", ButtonStyle.Secondary, page - 1),
    );
  if (submissions.length > pageSize)
    navigation.addComponents(
      reportButton("view", id, "Next", ButtonStyle.Secondary, page + 1),
    );
  await interaction.reply({
    ephemeral: true,
    allowedMentions,
    embeds: [
      {
        title: "Message report",
        description: `[Open original message](${link})\n\n${summary}`,
      },
    ],
    components: navigation.components.length
      ? [controls, navigation]
      : [controls],
  });
}
