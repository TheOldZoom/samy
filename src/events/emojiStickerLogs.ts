import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.GuildEmojiCreate,
  execute: async (client, emoji) =>
    sendServerLog(
      client,
      emoji.guild,
      "server",
      "Emoji created",
      `**Emoji:** ${emoji.name} (${emoji.id})`,
    ),
});
