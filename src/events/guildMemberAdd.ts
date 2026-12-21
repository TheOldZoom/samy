import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import { isModuleEnabled } from "@/modules/settings";
import {
  deliverMemberMessage,
  memberMessageFailureReason,
} from "@/utils/deliverMemberMessage";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import { trackInviteJoin } from "@/libs/InviteTracking";
import { icons } from "@/utils/icons";

export default new Event({
  name: "guildMemberAdd",

  async execute(client, member) {
    const invite = await trackInviteJoin(member.guild, member);
    await recordGuildEvent({
      guildId: member.guild.id,
      type: "member_join",
      targetId: member.id,
      targetIsBot: member.user.bot,
      metadata: {
        inviteCode: invite.inviteCode,
        inviterId: invite.inviterId,
      },
    });
    await sendServerLog(client, member.guild, {
      category: "members",
      action: "join",
      title: "Member joined",
      icon: icons.join,
      targetId: member.id,
      ignoredMember: member,
      botAction: member.user.bot,
      fields: [
        { label: "Member", value: `${member.user.tag} (<@${member.id}>)` },
        {
          label: "Invite",
          value: `${invite.inviteCode ? `\`${invite.inviteCode}\`` : "Could not determine"}${invite.inviterId ? ` · Inviter: <@${invite.inviterId}>` : ""}`,
        },
      ],
    });
    if (!(await isModuleEnabled(member.guild.id, "welcome"))) return;
    const welcomes = await prisma.welcome.findMany({
      where: { guildId: member.guild.id },
    });

    for (const welcome of welcomes) {
      const channel = await member.guild.channels
        .fetch(welcome.channelId)
        .catch(() => null);

      if (!channel || !channel.isTextBased() || !("send" in channel)) {
        continue;
      }

      const result = await deliverMemberMessage(
        channel,
        welcome.message,
        member,
      );

      if (!result.success) {
        client.logger.error(
          {
            guildId: member.guild.id,
            channelId: welcome.channelId,
            reason: memberMessageFailureReason(result.failure),
            err:
              result.failure.type === "send-failed"
                ? result.failure.error
                : undefined,
          },
          "Failed to deliver welcome message",
        );
      }
    }
  },
});
