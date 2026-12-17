import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.ChannelCreate,
  execute: async (client, channel) => {
    if (!channel.guild) return;
    const actorId = await findAuditActorId(
      channel.guild,
      AuditLogEvent.ChannelCreate,
      targetMatches(channel.id),
    );
    await sendServerLog(client, channel.guild, {
      category: "channels",
      action: "create",
      title: "Channel created",
      icon: icons.createchannel,
      actorId: actorId ?? undefined,
      channelId: channel.id,
      fields: [
        { label: "Channel", value: `${channel.name} (<#${channel.id}>)` },
        ...actorFields("Created by", actorId),
      ],
    });
  },
});
