import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import { isModuleEnabled } from "@/modules/settings";
import { AuditLogEvent } from "discord.js";
import {
  deliverMemberMessage,
  memberMessageFailureReason,
} from "@/utils/deliverMemberMessage";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import {
  actorFields,
  findRecentAuditEntry,
  targetMatches,
} from "@/libs/AuditLog";
import { trackInviteLeave } from "@/libs/InviteTracking";
import { icons } from "@/utils/icons";

export default new Event({
  name: "guildMemberRemove",

  async execute(client, member) {
    const kickEntry = await findRecentAuditEntry(
      member.guild,
      AuditLogEvent.MemberKick,
      targetMatches(member.id),
    );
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
      await sendServerLog(client, member.guild, {
        category: "moderation",
        action: "kick",
        title: "Member kicked",
        icon: icons.kick,
        actorId: kickEntry.executorId ?? undefined,
        targetId: member.id,
        ignoredMember: member,
        fields: [
          { label: "Member", value: `${member.user.tag} (<@${member.id}>)` },
          ...actorFields("Moderator", kickEntry.executorId),
          {
            label: "Reason",
            value:
              kickEntry.reason ?? existing?.reason ?? "No reason provided.",
          },
          ...(existing
            ? [{ label: "Case", value: `#${existing.number}` }]
            : []),
        ],
      });
      await recordGuildEvent({
        guildId: member.guild.id,
        type: "moderation_action",
        actorId: kickEntry.executorId ?? existing?.moderatorId,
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
    await sendServerLog(client, member.guild, {
      category: "members",
      action: "leave",
      title: "Member left",
      icon: icons.leave,
      targetId: member.id,
      ignoredMember: member,
      botAction: member.user.bot,
      fields: [
        { label: "Member", value: `${member.user.tag} (<@${member.id}>)` },
        ...(inviteResult?.fake
          ? [
              {
                label: "Note",
                value: "Possible fake join: left within the configured window.",
              },
            ]
          : []),
      ],
    });
    if (!(await isModuleEnabled(member.guild.id, "leave"))) return;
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
