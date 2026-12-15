import { ChannelType, Events } from "discord.js";
import Event from "@/classes/Event";
import { invalidateGuildData } from "@/api/services/guild-data";
import { unlistDeletedShowcaseChannel } from "@/api/services/showcase";

export default new Event({
  name: Events.ChannelDelete,
  async execute(_client, channel) {
    if (channel.type !== ChannelType.GuildText) return;
    if (await unlistDeletedShowcaseChannel(channel.guild.id, channel.id))
      invalidateGuildData(channel.guild);
  },
});
