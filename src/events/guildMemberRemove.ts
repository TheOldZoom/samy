import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import { AuditLogEvent, PermissionFlagsBits } from "discord.js";
import {
  deliverMemberMessage,
  memberMessageFailureReason,
} from "@/utils/deliverMemberMessage";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import { trackInviteLeave } from "@/libs/InviteTracking";

export default new Event({
  name: "guildMemberRemove",

  async execute(client, member) {
    let kickEntry = null;
    if (
      member.guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)
    ) {
      const logs = await member.guild
        .fetchAuditLogs({ type: AuditLogEvent.MemberKick, limit: 5 })
        .catch(() => null);
      kickEntry =
        logs?.entries.find(
          (entry) =>
            entry.target?.id === member.id &&
            Date.now() - entry.createdTimestamp < 15_000,
        ) ?? null;
    }
    if (kickEntry) {
      const existing = await prisma.moderationCase.findFirst({
        where: {
          guildId: member.guild.id,
          userId: member.id,
          type: "kick",
          createdAt: { gte: new Date(Date.now() - 5 * 60_000) },
        },
        orderBy: { createdAt: "desc" },
      });
      await sendServerLog(
        client,
        member.guild,
        "moderation",
        "Member kicked",
        `**Member:** ${member.user.tag} (<@${member.id}>)\n**Moderator:** <@${kickEntry.executor?.id ?? "unknown"}>\n**Reason:** ${kickEntry.reason ?? existing?.reason ?? "No reason provided."}${existing ? `\n**Case:** #${existing.number}` : ""}`,
        { actorId: kickEntry.executor?.id, targetId: member.id },
      );
      await recordGuildEvent({
        guildId: member.guild.id,
        type: "moderation_action",
        actorId: kickEntry.executor?.id ?? existing?.moderatorId,
        targetId: member.id,
        metadata: { action: "kick", caseId: existing?.id ?? null },
      });
    }
    const latestJoin = await prisma.guildMembershipEvent.findFirst({
      where: { guildId: member.guild.id, userId: member.id, kind: "JOIN" },
      orderBy: { occurredAt: "desc" },
    });
    const seconds = latestJoin
      ? Math.max(
          0,
          Math.round((Date.now() - latestJoin.occurredAt.getTime()) / 1000),
        )
      : null;
    const inviteResult = await trackInviteLeave(member.guild, member);
    await recordGuildEvent({
      guildId: member.guild.id,
      type: "member_leave",
      targetId: member.id,
      targetIsBot: member.user.bot,
      metadata: {
        membershipSeconds: seconds,
        fake: inviteResult?.fake ?? false,
      },
    });
    await sendServerLog(
      client,
      member.guild,
      "members",
      "Member left",
      `**Member:** ${member.user.tag} (<@${member.id}>)${inviteResult?.fake ? "\n**Possible fake join:** left within the configured window." : ""}`,
      { targetId: member.id, botAction: member.user.bot },
    );
    const leaves = await prisma.leave.findMany({
      where: { guildId: member.guild.id },
    });

    for (const leave of leaves) {
      const channel = await member.guild.channels
        .fetch(leave.channelId)
        .catch(() => null);

      if (!channel || !channel.isTextBased() || !("send" in channel)) {
        continue;
      }

      const result = await deliverMemberMessage(channel, leave.message, member);

      if (!result.success) {
        client.logger.error(
          {
            guildId: member.guild.id,
            channelId: leave.channelId,
            reason: memberMessageFailureReason(result.failure),
            err:
              result.failure.type === "send-failed"
                ? result.failure.error
                : undefined,
          },
          "Failed to deliver leave message",
        );
      }
    }
  },
});
