import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import { updateInviteSnapshot } from "@/libs/InviteTracking";

export default new Event({
  name: Events.InviteCreate,
  execute: async (client, invite) => {
    if (!invite.guild) return;
    const guild = client.guilds.cache.get(invite.guild.id);
    if (!guild) return;
    updateInviteSnapshot(guild, invite);
    await recordGuildEvent({
      guildId: guild.id,
      type: "invite_create",
      actorId: invite.inviter?.id,
      channelId: invite.channelId,
      metadata: { inviteCode: invite.code },
    });
    await sendServerLog(
      client,
      guild,
      "invites",
      "Invite created",
      `**Code:** \`${invite.code}\`\n**Creator:** ${invite.inviter ? `<@${invite.inviter.id}>` : "Unknown"}\n**Channel:** ${invite.channel ? `<#${invite.channel.id}>` : "Unknown"}`,
      {
        actorId: invite.inviter?.id ?? undefined,
        channelId: invite.channelId ?? undefined,
      },
    );
  },
});
