import {
  Collection,
  Events,
  type Message,
  type PartialMessage,
} from "discord.js";
import Event from "@/classes/Event";
import {
  cacheMessageContent,
  getCachedMessageAuthorIsBot,
  getCachedMessageContent,
  sendServerLog,
} from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";

export default new Event({
  name: Events.MessageDelete,
  execute: async (client, message) => {
    const full = message as Message | PartialMessage;
    if (!full.guild) return;
    const before = getCachedMessageContent(full.guild.id, full.id);
    const authorIsBot =
      full.author?.bot ??
      getCachedMessageAuthorIsBot(full.guild.id, full.id) ??
      false;
    await recordGuildEvent({
      guildId: full.guild.id,
      type: "message_delete",
      actorId: full.author?.id,
      actorIsBot: authorIsBot,
      channelId: full.channelId,
      metadata: { count: 1 },
    });
    await sendServerLog(
      client,
      full.guild,
      "messages",
      "Message deleted",
      `**Author:** <@${full.author?.id ?? "unknown"}>\n**Channel:** <#${full.channelId}>\n${before ? `**Content:** ${before.slice(0, 1500)}` : "*Message content was not cached.*"}`,
      {
        actorId: full.author?.id,
        channelId: full.channelId,
        botAction: full.author?.bot,
      },
    );
  },
});
