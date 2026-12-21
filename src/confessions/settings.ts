import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type TextChannel,
} from "discord.js";
import { z } from "zod";
import { fail } from "@/api/http/private-response";
import prisma from "@/libs/Prisma";
import type { GuildConfig, Prisma } from "@/libs/prisma/client";

const select = {
  confessionEnabled: true,
  confessionMode: true,
  confessionPublicChannelId: true,
  confessionReviewChannelId: true,
  confessionCooldownSeconds: true,
  confessionCreateThreads: true,
  confessionRevision: true,
} as const;

const channelId = z
  .string()
  .regex(/^\d{15,22}$/)
  .nullable();
const changesSchema = z.strictObject({
  enabled: z.boolean().optional(),
  mode: z.enum(["APPROVAL", "AUTOMATIC"]).optional(),
  publicChannelId: channelId.optional(),
  reviewChannelId: channelId.optional(),
  cooldownSeconds: z.number().int().min(60).max(86_400).optional(),
  createThreads: z.boolean().optional(),
});

export function confessionSettings(
  row: Pick<GuildConfig, keyof typeof select> | null,
) {
  return {
    enabled: row?.confessionEnabled ?? false,
    mode: row?.confessionMode ?? ("APPROVAL" as const),
    publicChannelId: row?.confessionPublicChannelId ?? null,
    reviewChannelId: row?.confessionReviewChannelId ?? null,
    cooldownSeconds: row?.confessionCooldownSeconds ?? 300,
    createThreads: row?.confessionCreateThreads ?? false,
  };
}

export type ConfessionSettings = ReturnType<typeof confessionSettings>;

export async function readConfessionSettings(
  guildId: string,
  db: Prisma.TransactionClient = prisma,
) {
  const row = await db.guildConfig.findUnique({ where: { guildId }, select });
  return { ...confessionSettings(row), revision: row?.confessionRevision ?? 0 };
}

export async function lockConfessions(
  tx: Prisma.TransactionClient,
  guildId: string,
) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('confessions'), hashtext(${guildId}))`;
}

export function botCanSendConfession(channel: TextChannel, bot: GuildMember) {
  return !!channel
    .permissionsFor(bot)
    ?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
}

export async function updateConfessionSettings(guild: Guild, input: unknown) {
  const parsed = changesSchema.safeParse(input);
  if (!parsed.success || !Object.keys(parsed.data).length)
    return fail(
      400,
      "Use valid confession settings and a cooldown from 60 to 86400 seconds.",
    );
  const changes = parsed.data;
  const onlyDisabling =
    changes.enabled === false && Object.keys(changes).length === 1;
  const discord = onlyDisabling
    ? null
    : await Promise.all([
        guild.channels.fetch(),
        guild.members.fetchMe({ force: true }),
      ]);

  return prisma.$transaction(async (tx) => {
    await lockConfessions(tx, guild.id);
    const previous = await readConfessionSettings(guild.id, tx);
    const next = { ...previous, ...changes };
    if (next.publicChannelId && next.publicChannelId === next.reviewChannelId)
      return fail(400, "Choose different public and review channels.");
    if (next.enabled && !next.publicChannelId)
      return fail(400, "Choose a public confession channel.");
    if (next.enabled && next.mode === "APPROVAL" && !next.reviewChannelId)
      return fail(400, "Choose a review channel to require approval.");

    if (discord) {
      const [channels, bot] = discord;
      if (
        next.publicChannelId &&
        (next.enabled || changes.publicChannelId !== undefined)
      ) {
        const channel = channels.get(next.publicChannelId);
        if (
          channel?.type !== ChannelType.GuildText ||
          !botCanSendConfession(channel, bot)
        )
          return fail(
            400,
            "Choose a text channel where Samy can post confessions.",
          );
      }
      if (
        next.reviewChannelId &&
        ((next.enabled && next.mode === "APPROVAL") ||
          changes.reviewChannelId !== undefined)
      ) {
        const channel = channels.get(next.reviewChannelId);
        if (
          channel?.type !== ChannelType.GuildText ||
          !botCanSendConfession(channel, bot)
        )
          return fail(
            400,
            "Choose a text channel where Samy can post review notices.",
          );
      }
    }

    const channelsChanged =
      previous.publicChannelId !== next.publicChannelId ||
      previous.reviewChannelId !== next.reviewChannelId;
    const promptChanged =
      channelsChanged ||
      previous.enabled !== next.enabled ||
      previous.mode !== next.mode;
    const data = {
      confessionEnabled: next.enabled,
      confessionMode: next.mode,
      confessionPublicChannelId: next.publicChannelId,
      confessionReviewChannelId: next.reviewChannelId,
      confessionCooldownSeconds: next.cooldownSeconds,
      confessionCreateThreads: next.createThreads,
      confessionRevision: previous.revision + Number(promptChanged),
    };
    await tx.guildConfig.upsert({
      where: { guildId: guild.id },
      create: { guildId: guild.id, ...data },
      update: data,
    });
    if (channelsChanged)
      await tx.confession.updateMany({
        where: { guildId: guild.id, status: "PENDING" },
        data: { status: "EXPIRED", text: null },
      });
  });
}
