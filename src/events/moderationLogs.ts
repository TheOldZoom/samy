import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import {
  actorFields,
  findRecentAuditEntry,
  targetMatches,
} from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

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
    const entry = await findRecentAuditEntry(
      ban.guild,
      AuditLogEvent.MemberBanAdd,
      targetMatches(ban.user.id),
    );
    const existing = await caseFor(ban.guild.id, ban.user.id, "ban");
    const reason = entry?.reason ?? existing?.reason ?? "No reason provided.";
    await sendServerLog(client, ban.guild, {
      category: "moderation",
      action: "ban",
      title: "Member banned",
      icon: icons.ban,
      actorId: entry?.executorId ?? undefined,
      targetId: ban.user.id,
      fields: [
        { label: "Member", value: `${ban.user.tag} (<@${ban.user.id}>)` },
        ...actorFields("Moderator", entry?.executorId),
        { label: "Reason", value: reason },
        ...(existing ? [{ label: "Case", value: `#${existing.number}` }] : []),
      ],
    });
    await recordGuildEvent({
      guildId: ban.guild.id,
      type: "moderation_action",
      actorId: entry?.executorId ?? existing?.moderatorId,
      targetId: ban.user.id,
      metadata: { action: "ban", caseId: existing?.id ?? null },
    });
  },
});
