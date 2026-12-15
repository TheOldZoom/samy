import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.ChannelUpdate,
  execute: async (client, before, after) => {
    if (!("guild" in after) || !after.guild) return;
    if (!("name" in before) || !("name" in after)) return;
    const changes: string[] = [];
    if (before.name !== after.name)
      changes.push(`**Name:** ${before.name} → ${after.name}`);
    if ("topic" in before && "topic" in after && before.topic !== after.topic)
      changes.push(
        `**Topic:** ${before.topic ?? "*None*"} → ${after.topic ?? "*None*"}`,
      );
    if (
      "permissionOverwrites" in before &&
      "permissionOverwrites" in after &&
      before.permissionOverwrites.cache !== after.permissionOverwrites.cache
    )
      changes.push("**Permissions:** changed");
    if (!changes.length) return;
    await sendServerLog(
      client,
      after.guild,
      "channels",
      "Channel updated",
      `**Channel:** <#${after.id}>\n${changes.join("\n")}`,
      { channelId: after.id },
    );
  },
});
