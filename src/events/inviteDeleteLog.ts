import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import {
  actorFields,
  entryMatchesInviteCode,
  findAuditActorId,
} from "@/libs/AuditLog";
import { updateInviteSnapshot } from "@/libs/InviteTracking";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.InviteDelete,
  execute: async (client, invite) => {
    if (!invite.guild) return;
    const guild = client.guilds.cache.get(invite.guild.id);
    if (!guild) return;
    await updateInviteSnapshot(guild, invite, true);
    const actorId = await findAuditActorId(
      guild,
      AuditLogEvent.InviteDelete,
      (entry) => entryMatchesInviteCode(entry, invite.code),
    );
    await sendServerLog(client, guild, {
      category: "invites",
      action: "delete",
      title: "Invite deleted",
      icon: icons.delete,
      actorId: actorId ?? invite.inviter?.id ?? undefined,
      channelId: invite.channelId ?? undefined,
      fields: [
        { label: "Code", value: `\`${invite.code}\`` },
        ...(invite.inviter
          ? [{ label: "Creator", value: `<@${invite.inviter.id}>` }]
          : []),
        ...actorFields("Deleted by", actorId),
      ],
    });
  },
});
