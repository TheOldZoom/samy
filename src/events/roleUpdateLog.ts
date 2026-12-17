import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog, type LogField } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildRoleUpdate,
  execute: async (client, before, after) => {
    const changes: LogField[] = [];
    if (before.name !== after.name)
      changes.push({ label: "Name", value: `${before.name} → ${after.name}` });
    if (before.hexColor !== after.hexColor)
      changes.push({
        label: "Color",
        value: `${before.hexColor} → ${after.hexColor}`,
      });
    if (before.permissions.bitfield !== after.permissions.bitfield)
      changes.push({ label: "Permissions", value: "Changed" });
    if (!changes.length) return;
    const actorId = await findAuditActorId(
      after.guild,
      AuditLogEvent.RoleUpdate,
      targetMatches(after.id),
    );
    await sendServerLog(client, after.guild, {
      category: "roles",
      action: "update",
      title: "Role updated",
      icon: icons.updaterole,
      actorId: actorId ?? undefined,
      fields: [
        { label: "Role", value: after.name },
        ...actorFields("Updated by", actorId),
        ...changes,
      ],
    });
  },
});
