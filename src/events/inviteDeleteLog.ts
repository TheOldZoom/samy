import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { updateInviteSnapshot } from "@/libs/InviteTracking";

export default new Event({
  name: Events.InviteDelete,
  execute: async (client, invite) => {
    if (!invite.guild) return;
    const guild = client.guilds.cache.get(invite.guild.id);
    if (!guild) return;
    updateInviteSnapshot(guild, invite, true);
    await sendServerLog(
      client,
      guild,
      "invites",
      "Invite deleted",
      `**Code:** \`${invite.code}\`${invite.inviter ? `\n**Creator:** <@${invite.inviter.id}>` : ""}`,
      {
        actorId: invite.inviter?.id ?? undefined,
        channelId: invite.channelId ?? undefined,
      },
    );
  },
});
