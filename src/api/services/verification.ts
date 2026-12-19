import { createHash, randomBytes } from "node:crypto";
import {
  DiscordAPIError,
  RESTJSONErrorCodes,
  ShardClientUtil,
  type Guild,
} from "discord.js";
import type Client from "@/classes/Client";
import { isModuleEnabled } from "@/modules/settings";
import prisma from "@/libs/Prisma";
import { recordGuildEvent } from "@/libs/Analytics";
import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
  type Result,
} from "../http/private-response";

const tokenLifetimeMs = 10 * 60_000;
const resolvedFlagRetentionMs = 30 * 24 * 60 * 60_000;
const expiredTokenRetentionMs = 24 * 60 * 60_000;

type RiskSettings = {
  verificationAccountAgeEnabled: boolean;
  verificationAccountAgeDays: number;
  verificationJoinBurstEnabled: boolean;
  verificationJoinBurstCount: number;
};

export function discordAccountAgeDays(userId: string, now = Date.now()) {
  const createdAt = Number(BigInt(userId) >> 22n) + 1_420_070_400_000;
  return Math.max(0, Math.floor((now - createdAt) / 86_400_000));
}

export function hasVerificationRisk(
  accountAgeDays: number | null,
  joinBurstCount: number | null,
  settings: RiskSettings,
) {
  return (
    (settings.verificationAccountAgeEnabled &&
      accountAgeDays !== null &&
      accountAgeDays < settings.verificationAccountAgeDays) ||
    (settings.verificationJoinBurstEnabled &&
      joinBurstCount !== null &&
      joinBurstCount >= settings.verificationJoinBurstCount)
  );
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function validToken(token: string) {
  return token.length >= 32 && token.length <= 128;
}

export async function issueVerificationToken(guild: Guild, userId: string) {
  if (!(await isModuleEnabled(guild.id, "verification")))
    return fail(410, "Verification is disabled for this server");
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
    select: {
      verificationEnabled: true,
      verificationRoleId: true,
    },
  });
  if (!config?.verificationEnabled || !config.verificationRoleId)
    return fail(503, "This server has not finished configuring verification");

  const member = await guild.members
    .fetch({ user: userId, force: true })
    .catch((error: unknown) => {
      if (
        error instanceof DiscordAPIError &&
        error.code === RESTJSONErrorCodes.UnknownMember
      )
        return null;
      throw error;
    });
  if (!member)
    return fail(404, "You must still be a member of this server to verify");
  if (member.roles.cache.has(config.verificationRoleId))
    return okay({ alreadyVerified: true });

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + tokenLifetimeMs);
  await prisma.verificationToken.deleteMany({
    where: { guildId: guild.id, userId, consumedAt: null },
  });
  await prisma.verificationToken.create({
    data: {
      tokenHash: hashToken(token),
      guildId: guild.id,
      userId,
      expiresAt,
    },
  });
  return okay({ token, expiresAt: expiresAt.toISOString() });
}

export async function inspectVerificationToken(body: Body): Promise<Result> {
  const token = str(body.token);
  if (!validToken(token)) return fail(400, "Invalid verification link");
  const record = await prisma.verificationToken.findUnique({
    where: { tokenHash: hashToken(token) },
  });
  if (!record || record.consumedAt || record.expiresAt <= new Date())
    return fail(410, "This verification link has expired or was already used");
  if (!(await isModuleEnabled(record.guildId, "verification")))
    return fail(410, "Verification is disabled for this server");
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: record.guildId },
    select: { verificationEnabled: true, verificationRoleId: true },
  });
  if (!config?.verificationEnabled || !config.verificationRoleId)
    return fail(410, "Verification is not enabled for this server");
  return okay({
    guildId: record.guildId,
    userId: record.userId,
    expiresAt: record.expiresAt.toISOString(),
  });
}

async function assignVerificationRole(
  client: Client,
  guildId: string,
  userId: string,
  roleId: string,
): Promise<"assigned" | "member_missing" | "guild_missing"> {
  const assign = async (
    guild: Guild,
  ): Promise<"assigned" | "member_missing"> => {
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return "member_missing";
    await member.roles.add(roleId, "Completed website verification");
    await recordGuildEvent({
      guildId,
      type: "role_assigned",
      actorId: "verification",
      targetId: userId,
      targetIsBot: member.user.bot,
      metadata: { roleId, flow: "verification" },
    });
    return "assigned";
  };
  const guild = client.guilds.cache.get(guildId);
  if (guild) return assign(guild);
  if (!client.shard) return "guild_missing";

  const shardId = ShardClientUtil.shardIdForGuildId(
    guildId,
    client.shard.count,
  );
  const [result] = await client.shard.broadcastEval(
    async (shardClient, context) => {
      const guild = shardClient.guilds.cache.get(context.guildId);
      if (!guild) return "guild_missing" as const;
      const member = await guild.members
        .fetch(context.userId)
        .catch(() => null);
      if (!member) return "member_missing" as const;
      await member.roles.add(context.roleId, "Completed website verification");
      await recordGuildEvent({
        guildId: context.guildId,
        type: "role_assigned",
        actorId: "verification",
        targetId: context.userId,
        targetIsBot: member.user.bot,
        metadata: { roleId: context.roleId, flow: "verification" },
      });
      return "assigned" as const;
    },
    { shard: shardId, context: { guildId, userId, roleId } },
  );
  if (
    result === "assigned" ||
    result === "member_missing" ||
    result === "guild_missing"
  )
    return result;
  return "guild_missing";
}

async function sendRiskAlert(
  client: Client,
  guildId: string,
  channelId: string | null,
  userId: string,
  flag: {
    accountAgeDays: number | null;
    accountAgeLimitDays: number | null;
    joinBurstCount: number | null;
    joinBurstLimit: number | null;
    joinBurstWindowMinutes: number | null;
  },
) {
  if (!channelId) return;
  const content = [
    `Verification review requested for <@${userId}>.`,
    flag.accountAgeDays !== null
      ? `Account age: ${flag.accountAgeDays} days (flag threshold: ${flag.accountAgeLimitDays})`
      : null,
    flag.joinBurstCount !== null
      ? `Recent non-bot joins: ${flag.joinBurstCount} in ${flag.joinBurstWindowMinutes} minutes (flag threshold: ${flag.joinBurstLimit})`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
  const send = async (guild: Guild) => {
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased() || !("send" in channel)) return false;
    await channel.send({
      content,
      allowedMentions: { users: [] },
    });
    return true;
  };
  const guild = client.guilds.cache.get(guildId);
  if (guild) {
    try {
      if (await send(guild)) return;
    } catch (error) {
      client.logger.error(
        { err: error, guildId, channelId, userId },
        "Could not send verification risk alert",
      );
      return;
    }
    client.logger.warn(
      { guildId, channelId },
      "Verification risk alert channel is unavailable",
    );
    return;
  }
  if (!client.shard) {
    client.logger.warn(
      { guildId, channelId },
      "Verification alert guild is unavailable",
    );
    return;
  }
  try {
    const shardId = ShardClientUtil.shardIdForGuildId(
      guildId,
      client.shard.count,
    );
    const sent = await client.shard.broadcastEval(
      async (shardClient, context) => {
        const guild = shardClient.guilds.cache.get(context.guildId);
        const channel = guild
          ? await guild.channels.fetch(context.channelId).catch(() => null)
          : null;
        if (!channel?.isTextBased() || !("send" in channel)) return false;
        await channel.send({
          content: context.content,
          allowedMentions: { users: [] },
        });
        return true;
      },
      { shard: shardId, context: { guildId, channelId, content } },
    );
    if (!sent)
      client.logger.warn(
        { guildId, channelId },
        "Verification risk alert channel is unavailable",
      );
  } catch (error) {
    client.logger.error(
      { err: error, guildId, channelId, userId },
      "Could not send verification risk alert",
    );
  }
}

export async function completeVerification(
  client: Client,
  body: Body,
): Promise<Result> {
  const token = str(body.token);
  const userId = str(body.userId);
  if (!validToken(token) || !snowflake(userId))
    return fail(400, "Invalid verification request");

  const tokenHash = hashToken(token);
  const record = await prisma.verificationToken.findUnique({
    where: { tokenHash },
  });
  if (!record || record.expiresAt <= new Date())
    return fail(410, "This verification link has expired");
  if (record.consumedAt)
    return fail(409, "This verification link was already used");
  if (record.userId !== userId)
    return fail(
      403,
      "Sign in with the Discord account that requested verification",
    );

  if (!(await isModuleEnabled(record.guildId, "verification")))
    return fail(410, "Verification is disabled for this server");
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: record.guildId },
    select: {
      verificationEnabled: true,
      verificationRoleId: true,
      verificationLogChannelId: true,
      verificationAccountAgeEnabled: true,
      verificationAccountAgeDays: true,
      verificationJoinBurstEnabled: true,
      verificationJoinBurstCount: true,
      verificationJoinBurstWindowMinutes: true,
    },
  });
  if (!config?.verificationEnabled || !config.verificationRoleId)
    return fail(410, "Verification is not enabled for this server");

  const now = new Date();
  const accountAgeDays = config.verificationAccountAgeEnabled
    ? discordAccountAgeDays(userId, now.getTime())
    : null;
  const joinBurstCount = config.verificationJoinBurstEnabled
    ? await prisma.guildMembershipEvent.count({
        where: {
          guildId: record.guildId,
          kind: "JOIN",
          isBot: false,
          occurredAt: {
            gte: new Date(
              now.getTime() -
                config.verificationJoinBurstWindowMinutes * 60_000,
            ),
          },
        },
      })
    : null;
  const flagged = hasVerificationRisk(accountAgeDays, joinBurstCount, config);

  const claimed = await prisma.verificationToken.updateMany({
    where: {
      tokenHash,
      consumedAt: null,
      expiresAt: { gt: now },
    },
    data: { consumedAt: now },
  });
  if (!claimed.count)
    return fail(409, "This verification link was already used");

  try {
    const assigned = await assignVerificationRole(
      client,
      record.guildId,
      userId,
      config.verificationRoleId,
    );
    if (assigned !== "assigned") {
      await prisma.verificationToken.updateMany({
        where: { tokenHash, consumedAt: now },
        data: { consumedAt: null },
      });
      return fail(
        assigned === "member_missing" ? 404 : 503,
        assigned === "member_missing"
          ? "You must still be a member of this server to verify"
          : "The server is temporarily unavailable",
      );
    }

    let flagId: string | null = null;
    if (flagged) {
      const flag = await prisma.verificationFlag.create({
        data: {
          tokenHash,
          guildId: record.guildId,
          userId,
          accountAgeDays,
          accountAgeLimitDays: config.verificationAccountAgeEnabled
            ? config.verificationAccountAgeDays
            : null,
          joinBurstCount,
          joinBurstLimit: config.verificationJoinBurstEnabled
            ? config.verificationJoinBurstCount
            : null,
          joinBurstWindowMinutes: config.verificationJoinBurstEnabled
            ? config.verificationJoinBurstWindowMinutes
            : null,
        },
      });
      flagId = flag.id;
      await sendRiskAlert(
        client,
        record.guildId,
        config.verificationLogChannelId,
        userId,
        {
          accountAgeDays,
          accountAgeLimitDays: config.verificationAccountAgeEnabled
            ? config.verificationAccountAgeDays
            : null,
          joinBurstCount,
          joinBurstLimit: config.verificationJoinBurstEnabled
            ? config.verificationJoinBurstCount
            : null,
          joinBurstWindowMinutes: config.verificationJoinBurstEnabled
            ? config.verificationJoinBurstWindowMinutes
            : null,
        },
      );
    }
    return okay({ verified: true, flagged, flagId });
  } catch (error) {
    await prisma.verificationToken.updateMany({
      where: { tokenHash, consumedAt: now },
      data: { consumedAt: null },
    });
    throw error;
  }
}

export async function listVerificationFlags(guildId: string): Promise<Result> {
  await purgeVerificationData();
  const flags = await prisma.verificationFlag.findMany({
    where: { guildId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return okay(
    flags.map((flag) => ({
      id: flag.id,
      userId: flag.userId,
      accountAgeDays: flag.accountAgeDays,
      accountAgeLimitDays: flag.accountAgeLimitDays,
      joinBurstCount: flag.joinBurstCount,
      joinBurstLimit: flag.joinBurstLimit,
      joinBurstWindowMinutes: flag.joinBurstWindowMinutes,
      createdAt: flag.createdAt.toISOString(),
      reviewedAt: flag.reviewedAt?.toISOString() ?? null,
      reviewedBy: flag.reviewedBy,
    })),
  );
}

export async function purgeVerificationData() {
  const now = new Date();
  const resolvedBefore = new Date(now.getTime() - resolvedFlagRetentionMs);
  const expiredBefore = new Date(now.getTime() - expiredTokenRetentionMs);
  const [flags, tokens] = await Promise.all([
    prisma.verificationFlag.deleteMany({
      where: { reviewedAt: { lt: resolvedBefore } },
    }),
    prisma.verificationToken.deleteMany({
      where: { expiresAt: { lt: expiredBefore } },
    }),
  ]);
  return { flags: flags.count, tokens: tokens.count };
}

export async function reviewVerificationFlag(
  guildId: string,
  userId: string,
  body: Body,
): Promise<Result> {
  const flagId = str(body.flagId);
  if (!flagId || flagId.length > 64) return fail(400, "Invalid review request");
  const updated = await prisma.verificationFlag.updateMany({
    where: { id: flagId, guildId, reviewedAt: null },
    data: { reviewedAt: new Date(), reviewedBy: userId },
  });
  if (!updated.count) return fail(404, "Pending verification flag not found");
  return okay({ reviewed: true });
}
