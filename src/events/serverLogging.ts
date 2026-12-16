import {
  AuditLogEvent,
  ChannelType,
  Events,
  PermissionFlagsBits,
  type GuildChannel,
  type Role,
} from "discord.js";
import Event from "@/classes/Event";
import {
  cacheMessageContent,
  getCachedMessageContent,
  sendServerLog,
} from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";

export default new Event({
  name: Events.MessageCreate,
  execute: async (client, message) => {
    if (!message.guild) return;
    await cacheMessageContent(message);
    await recordGuildEvent({
      guildId: message.guild.id,
      type: "message_create",
      actorId: message.author.id,
      actorIsBot: message.author.bot,
      channelId: message.channelId,
      metadata: { count: 1 },
    });
  },
});
