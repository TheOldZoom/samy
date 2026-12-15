import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.ChannelDelete,
  execute: async (client, channel) => {
    if (!("guild" in channel) || !channel.guild) return;
    await sendServerLog(
      client,
      channel.guild,
      "channels",
      "Channel deleted",
      `**Channel:** ${channel.name} (${channel.id})`,
      { channelId: channel.id },
    );
  },
});
