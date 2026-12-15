import { AuditLogEvent, Events, PermissionFlagsBits } from "discord.js";
import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";

async function audit(guild: any, type: AuditLogEvent) {
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog))
    return null;
  const logs = await guild.fetchAuditLogs({ type, limit: 5 }).catch(() => null);
  if (!logs) return null;
  return (
    logs.entries.find(
      (entry: any) => Date.now() - entry.createdTimestamp < 15_000,
    ) ?? null
  );
}

async function caseFor(guildId: string, userId: string, type: "ban" | "kick") {
  return prisma.moderationCase.findFirst({
    where: {
      guildId,
      userId,
      type: { in: type === "ban" ? ["ban", "tempban"] : ["kick"] },
      createdAt: { gte: new Date(Date.now() - 5 * 60_000) },
    },
    orderBy: { createdAt: "desc" },
  });
}

export default new Event({
  name: Events.GuildBanAdd,
  execute: async (client, ban) => {
    const entry = await audit(ban.guild, AuditLogEvent.MemberBanAdd);
    const existing = await caseFor(ban.guild.id, ban.user.id, "ban");
    const reason = entry?.reason ?? existing?.reason ?? "No reason provided.";
    await sendServerLog(
      client,
      ban.guild,
      "moderation",
      "Member banned",
      `**Member:** ${ban.user.tag} (<@${ban.user.id}>)\n**Moderator:** ${entry?.executor ? `<@${entry.executor.id}>` : "Unknown"}\n**Reason:** ${reason}${existing ? `\n**Case:** #${existing.number}` : ""}`,
      { actorId: entry?.executor?.id, targetId: ban.user.id },
    );
    await recordGuildEvent({
      guildId: ban.guild.id,
      type: "moderation_action",
      actorId: entry?.executor?.id ?? existing?.moderatorId,
      targetId: ban.user.id,
      metadata: { action: "ban", caseId: existing?.id ?? null },
    });
  },
});
