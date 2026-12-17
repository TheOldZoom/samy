import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import {
  actorFields,
  findRecentAuditEntry,
  targetMatches,
} from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.MessageBulkDelete,
  execute: async (client, messages) => {
    const first = messages.first();
    if (!first?.guild) return;
    const deleteEntry = await findRecentAuditEntry(
      first.guild,
      AuditLogEvent.MessageBulkDelete,
      targetMatches(first.channelId),
    );
    const deletedById = deleteEntry?.executorId ?? null;
    await sendServerLog(client, first.guild, {
      category: "messages",
      action: "delete",
      title: "Messages bulk deleted",
      icon: icons.delete,
      actorId: deletedById ?? undefined,
      channelId: first.channelId,
      fields: [
        { label: "Channel", value: `<#${first.channelId}>` },
        ...actorFields("Deleted by", deletedById),
        {
          label: "Count",
          value: `${messages.size} message${messages.size === 1 ? "" : "s"}`,
        },
      ],
    });
  },
});
