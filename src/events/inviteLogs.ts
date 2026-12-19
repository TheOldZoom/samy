import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import { updateInviteSnapshot } from "@/libs/InviteTracking";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.InviteCreate,
  execute: async (client, invite) => {
    if (!invite.guild) return;
    const guild = client.guilds.cache.get(invite.guild.id);
    if (!guild) return;
    await updateInviteSnapshot(guild, invite);
    await recordGuildEvent({
      guildId: guild.id,
      type: "invite_create",
      actorId: invite.inviter?.id,
      channelId: invite.channelId,
      metadata: { inviteCode: invite.code },
    });
    await sendServerLog(client, guild, {
      category: "invites",
      action: "create",
      title: "Invite created",
      icon: icons.invite,
      actorId: invite.inviter?.id ?? undefined,
      channelId: invite.channelId ?? undefined,
      fields: [
        { label: "Code", value: `\`${invite.code}\`` },
        ...(invite.inviter
          ? [{ label: "Creator", value: `<@${invite.inviter.id}>` }]
          : []),
        ...(invite.channel
          ? [{ label: "Channel", value: `<#${invite.channel.id}>` }]
          : []),
      ],
    });
  },
});
