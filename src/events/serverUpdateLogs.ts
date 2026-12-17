import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import {
  actorFields,
  entryChangesKey,
  findAuditActorId,
} from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildUpdate,
  execute: async (client, before, after) => {
    if (before.name !== after.name) {
      const actorId = await findAuditActorId(
        after,
        AuditLogEvent.GuildUpdate,
        (entry) =>
          entry.targetId === after.id && entryChangesKey(entry, "name"),
      );
      await sendServerLog(client, after, {
        category: "server",
        action: "update",
        title: "Server name changed",
        icon: icons.updateserver,
        actorId: actorId ?? undefined,
        thumbnailUrl:
          after.iconURL({ extension: "png", size: 128 }) ?? undefined,
        fields: [
          ...actorFields("Changed by", actorId),
          { label: "Before", value: before.name },
          { label: "After", value: after.name },
        ],
      });
    }
    if (before.icon !== after.icon) {
      const actorId = await findAuditActorId(
        after,
        AuditLogEvent.GuildUpdate,
        (entry) =>
          entry.targetId === after.id && entryChangesKey(entry, "icon_hash"),
      );
      await sendServerLog(client, after, {
        category: "server",
        action: "update",
        title: "Server icon changed",
        icon: icons.updateserver,
        actorId: actorId ?? undefined,
        thumbnailUrl:
          after.iconURL({ extension: "png", size: 128 }) ?? undefined,
        description: "The server icon was updated.",
        fields: actorFields("Changed by", actorId),
      });
    }
  },
});
