import { Events, type Message, type PartialMessage } from "discord.js";
import Event from "@/classes/Event";
import {
  cacheMessageContent,
  getCachedMessageContent,
  sendServerLog,
} from "@/libs/ServerLogging";
import { icons } from "@/utils/icons";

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
    await sendServerLog(client, after.guild, {
      category: "messages",
      action: "update",
      title: "Message edited",
      icon: icons.edit,
      actorId: after.author.id,
      channelId: after.channelId,
      botAction: after.author.bot,
      fields: [
        { label: "Author", value: `<@${after.author.id}>` },
        { label: "Channel", value: `<#${after.channelId}>` },
        {
          label: "Before",
          value: oldContent.slice(0, 1_200),
          block: true,
        },
        {
          label: "After",
          value: after.content.slice(0, 1_200),
          block: true,
        },
      ],
    });
  },
});
