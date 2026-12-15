import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.MessageBulkDelete,
  execute: async (client, messages) => {
    const first = messages.first();
    if (!first?.guild) return;
    await sendServerLog(
      client,
      first.guild,
      "messages",
      "Messages bulk deleted",
      `${messages.size} message${messages.size === 1 ? "" : "s"} deleted in <#${first.channelId}>.`,
      { channelId: first.channelId },
    );
  },
});
