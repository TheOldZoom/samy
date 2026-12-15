import { Events, PermissionsBitField } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.ChannelCreate,
  execute: async (client, channel) => {
    if (!channel.guild) return;
    await sendServerLog(
      client,
      channel.guild,
      "channels",
      "Channel created",
      `**Channel:** ${channel.name} (<#${channel.id}>)`,
      { channelId: channel.id },
    );
  },
});
