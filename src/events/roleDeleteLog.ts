import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildRoleDelete,
  execute: async (client, role) => {
    const actorId = await findAuditActorId(
      role.guild,
      AuditLogEvent.RoleDelete,
      targetMatches(role.id),
    );
    await sendServerLog(client, role.guild, {
      category: "roles",
      action: "delete",
      title: "Role deleted",
      icon: icons.deleterole,
      actorId: actorId ?? undefined,
      fields: [
        { label: "Role", value: `${role.name} (${role.id})` },
        ...actorFields("Deleted by", actorId),
      ],
    });
  },
});
