import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.GuildStickerDelete,
  execute: async (client, sticker) => {
    if (!sticker.guild) return;
    await sendServerLog(
      client,
      sticker.guild,
      "server",
      "Sticker deleted",
      `**Sticker:** ${sticker.name} (${sticker.id})`,
    );
  },
});
