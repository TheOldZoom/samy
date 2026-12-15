import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.GuildEmojiDelete,
  execute: async (client, emoji) =>
    sendServerLog(
      client,
      emoji.guild,
      "server",
      "Emoji deleted",
      `**Emoji:** ${emoji.name} (${emoji.id})`,
    ),
});
