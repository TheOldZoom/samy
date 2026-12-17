import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog, type LogField } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.ChannelUpdate,
  execute: async (client, before, after) => {
    if (!("guild" in after) || !after.guild) return;
    if (!("name" in before) || !("name" in after)) return;
    const changes: LogField[] = [];
    if (before.name !== after.name)
      changes.push({ label: "Name", value: `${before.name} → ${after.name}` });
    if ("topic" in before && "topic" in after && before.topic !== after.topic)
      changes.push({
        label: "Topic",
        value: `${before.topic ?? "*None*"} → ${after.topic ?? "*None*"}`,
      });
    if (
      "permissionOverwrites" in before &&
      "permissionOverwrites" in after &&
      before.permissionOverwrites.cache !== after.permissionOverwrites.cache
    )
      changes.push({ label: "Permissions", value: "Changed" });
    if (!changes.length) return;
    const actorId = await findAuditActorId(
      after.guild,
      AuditLogEvent.ChannelUpdate,
      targetMatches(after.id),
    );
    await sendServerLog(client, after.guild, {
      category: "channels",
      action: "update",
      title: "Channel updated",
      icon: icons.updatechannel,
      actorId: actorId ?? undefined,
      channelId: after.id,
      fields: [
        { label: "Channel", value: `<#${after.id}>` },
        ...actorFields("Updated by", actorId),
        ...changes,
      ],
    });
  },
});
