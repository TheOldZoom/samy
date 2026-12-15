import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.GuildUpdate,
  execute: async (client, before, after) => {
    if (before.name !== after.name)
      await sendServerLog(
        client,
        after,
        "server",
        "Server name changed",
        `**Before:** ${before.name}\n**After:** ${after.name}`,
      );
    if (before.icon !== after.icon)
      await sendServerLog(
        client,
        after,
        "server",
        "Server icon changed",
        "The server icon was updated.",
      );
  },
});
