import {
  AuditLogEvent,
  Events,
  type Message,
  type PartialMessage,
} from "discord.js";
import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import {
  getCachedMessageAuthorIsBot,
  getCachedMessageContent,
  sendServerLog,
} from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import { actorFields, findRecentAuditEntry } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.MessageDelete,
  execute: async (client, message) => {
    const full = message as Message | PartialMessage;
    if (!full.guild) return;
    const deletedByAutoMod = await prisma.autoModActionAttempt
      .findFirst({
        where: {
          slot: "delete",
          status: { in: ["running", "completed", "uncertain"] },
          incident: { guildId: full.guild.id, messageId: full.id },
        },
        select: { incidentId: true },
      })
      .catch(() => null);
    const before = getCachedMessageContent(full.guild.id, full.id);
    const authorIsBot =
      full.author?.bot ??
      getCachedMessageAuthorIsBot(full.guild.id, full.id) ??
      false;
    const deleteEntry = await findRecentAuditEntry(
      full.guild,
      AuditLogEvent.MessageDelete,
      (entry) => {
        const extra = entry.extra as { channel?: { id?: string } } | null;
        return (
          extra?.channel?.id === full.channelId &&
          (!full.author?.id || entry.targetId === full.author.id)
        );
      },
    );
    const deletedById = deleteEntry?.executorId ?? null;
    await recordGuildEvent({
      guildId: full.guild.id,
      type: "message_delete",
      actorId: full.author?.id,
      actorIsBot: authorIsBot,
      channelId: full.channelId,
      metadata: { count: 1 },
    });
    if (deletedByAutoMod) return;
    await sendServerLog(client, full.guild, {
      category: "messages",
      action: "delete",
      title: "Message deleted",
      icon: icons.delete,
      actorId: deletedById ?? full.author?.id,
      channelId: full.channelId,
      botAction: full.author?.bot,
      fields: [
        ...(full.author
          ? [{ label: "Author", value: `<@${full.author.id}>` }]
          : []),
        ...actorFields("Deleted by", deletedById),
        { label: "Channel", value: `<#${full.channelId}>` },
        before
          ? {
              label: "Content",
              value: before.slice(0, 1_500),
              block: true,
            }
          : { label: "Content", value: "*Message content was not cached.*" },
      ],
    });
  },
});
