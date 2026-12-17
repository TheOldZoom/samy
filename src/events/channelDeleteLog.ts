import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import {
  deleteLogWebhookForChannel,
  sendServerLog,
} from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.ChannelDelete,
  execute: async (client, channel) => {
    if (!("guild" in channel) || !channel.guild) return;
    const actorId = await findAuditActorId(
      channel.guild,
      AuditLogEvent.ChannelDelete,
      targetMatches(channel.id),
    );
    await deleteLogWebhookForChannel(channel.guild.id, channel.id);
    await sendServerLog(client, channel.guild, {
      category: "channels",
      action: "delete",
      title: "Channel deleted",
      icon: icons.deletechannel,
      actorId: actorId ?? undefined,
      channelId: channel.id,
      fields: [
        { label: "Channel", value: `${channel.name} (${channel.id})` },
        ...actorFields("Deleted by", actorId),
      ],
    });
  },
});
