import {
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type User,
} from "discord.js";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import type { Prisma } from "@/libs/prisma/client";
import { icons } from "@/utils/icons";
import { Container, Text, v2 } from "@/utils/ui/components";
import {
  appendDmSourceFooter,
  getInvokeMessage,
  invokeTypeFromAction,
  renderInvokeMessage,
  type InvokeMessageContext,
  type InvokeDmType,
} from "@/libs/invokeMessages";
import { cacheDiscordUsers } from "@/utils/userCache";
import { recordGuildEvent } from "@/libs/Analytics";

export const DEFAULT_REASON = "No reason provided.";

export function response(content: string, ephemeral = false) {
  return {
    ...v2(
      new Container().text(
        Text(`-# ${icons.hammer} · Moderation`),
        Text(content),
      ),
    ),
    ephemeral,
    allowedMentions: { parse: [] },
  };
}

export function canModerate(actor: GuildMember, target: GuildMember) {
  return (
    actor.guild.ownerId === actor.id ||
    actor.roles.highest.comparePositionTo(target.roles.highest) > 0
  );
}

type CaseInput = {
  guildId: string;
  type: string;
  user: User | string;
  moderator: User;
  reason: string;
  durationMs?: number | null;
  expiresAt?: Date | null;
};

export async function createCaseInTransaction(
  tx: Prisma.TransactionClient,
  { user, moderator, ...data }: CaseInput,
) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${data.guildId}))`;
  const last = await tx.moderationCase.findFirst({
    where: { guildId: data.guildId },
    orderBy: { number: "desc" },
    select: { number: true },
  });
  return tx.moderationCase.create({
    data: {
      ...data,
      userId: typeof user === "string" ? user : user.id,
      moderatorId: moderator.id,
      durationMs: data.durationMs == null ? null : BigInt(data.durationMs),
      number: (last?.number ?? 0) + 1,
    },
  });
}

export async function createCase({ user, moderator, ...data }: CaseInput) {
  const record = await prisma.$transaction((tx) =>
    createCaseInTransaction(tx, { ...data, user, moderator }),
  );

  // A profile write must not invalidate a case for a completed Discord action.
  const profiles = typeof user === "string" ? [moderator] : [moderator, user];
  await cacheDiscordUsers(...profiles).catch((err: unknown) => {
    (moderator.client as Client).logger.warn(
      { err, guildId: data.guildId, caseNumber: record.number },
      "Could not save moderation case profiles",
    );
  });
  const action = data.type.includes("ban")
    ? "ban"
    : data.type.includes("kick")
      ? "kick"
      : data.type.includes("mute")
        ? "mute"
        : data.type.includes("jail")
          ? "jail"
          : data.type.includes("warn")
            ? "warn"
            : data.type.includes("purge")
              ? "purge"
              : null;
  if (action)
    await recordGuildEvent({
      guildId: data.guildId,
      type: "moderation_action",
      actorId: moderator.id,
      targetId: typeof user === "string" ? user : user.id,
      metadata: { action, caseId: record.id },
    });

  return record;
}

export async function notify(
  target: User,
  guild: Guild,
  action: string,
  reason: string,
  caseNumber: number,
  duration?: string,
  options: { type?: InvokeDmType; reportFailure?: boolean } = {},
) {
  const failed = (error: unknown) => {
    if (options.reportFailure) throw error;
  };
  const type = options.type ?? invokeTypeFromAction(action);
  const actionIcon =
    action === "ban" || action === "temporary ban"
      ? icons.ban
      : action === "kick"
        ? icons.kick
        : action === "timeout"
          ? icons.timeout
          : action === "warning"
            ? icons.warning
            : action === "jail"
              ? icons.locked
              : icons.hammer;
  const actionLabel = action[0]!.toUpperCase() + action.slice(1);

  if (!type) {
    const fallback = appendDmSourceFooter(
      {
        kind: "cv2",
        body: v2(
          new Container().text(
            Text(`-# ${actionIcon} · Moderation action · **${actionLabel}**`),
            Text(
              [
                ``,
                `> Server: **${guild.name}**`,
                `> Case: **#${caseNumber}**`,
                duration ? `> Duration: **${duration}**` : null,
                `> Reason: ${reason}`,
              ]
                .filter(Boolean)
                .join("\n"),
            ),
          ),
        ),
      },
      guild,
    );
    if (fallback.success)
      await target
        .send({
          ...fallback.message.body,
          allowedMentions: { parse: [] },
        })
        .catch(failed);
    return;
  }

  const custom = await getInvokeMessage(guild.id, "dm", type).catch(() => null);
  const context: InvokeMessageContext = {
    type,
    guild,
    user: target,
    reason,
    caseNumber,
    duration,
    action,
  };
  const built = renderInvokeMessage(custom, type, context, { dmFooter: true });
  if (!built.success) {
    const fallback = appendDmSourceFooter(
      {
        kind: "cv2",
        body: v2(
          new Container().text(
            Text(`-# ${actionIcon} · Moderation action · **${actionLabel}**`),
            Text(
              [
                ``,
                `> Server: **${guild.name}**`,
                `> Case: **#${caseNumber}**`,
                duration ? `> Duration: **${duration}**` : null,
                `> Reason: ${reason}`,
              ]
                .filter(Boolean)
                .join("\n"),
            ),
          ),
        ),
      },
      guild,
    );
    if (!fallback.success) return;
    await target
      .send({ ...fallback.message.body, allowedMentions: { parse: [] } })
      .catch(failed);
    return;
  }

  await target
    .send({
      ...built.message.body,
      allowedMentions: { parse: [] },
    })
    .catch(failed);
}

export function hasBotPermission(guild: Guild, permission: bigint) {
  return guild.members.me?.permissions.has(permission) ?? false;
}

export const perms = PermissionFlagsBits;
