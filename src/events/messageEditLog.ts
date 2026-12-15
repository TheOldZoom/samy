import { Events, type Message, type PartialMessage } from "discord.js";
import Event from "@/classes/Event";
import {
  cacheMessageContent,
  getCachedMessageContent,
  sendServerLog,
} from "@/libs/ServerLogging";

export default new Event({
  name: Events.MessageUpdate,
  execute: async (client, before, after) => {
    if (!after.guild) return;
    if (before.partial) await before.fetch().catch(() => null);
    if (before.content === after.content) {
      await cacheMessageContent(after);
      return;
    }
    const oldContent =
      getCachedMessageContent(after.guild.id, after.id) ??
      (before.partial ? null : before.content) ??
      "*Not cached*";
    await cacheMessageContent(after);
    await sendServerLog(
      client,
      after.guild,
      "messages",
      "Message edited",
      `**Author:** <@${after.author.id}>\n**Channel:** <#${after.channelId}>\n**Before:** ${oldContent.slice(0, 1_200)}\n**After:** ${after.content.slice(0, 1_200)}`,
      {
        actorId: after.author.id,
        channelId: after.channelId,
        botAction: after.author.bot,
      },
    );
  },
});
