import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildRoleCreate,
  execute: async (client, role) => {
    const actorId = await findAuditActorId(
      role.guild,
      AuditLogEvent.RoleCreate,
      targetMatches(role.id),
    );
    await sendServerLog(client, role.guild, {
      category: "roles",
      action: "create",
      title: "Role created",
      icon: icons.createrole,
      actorId: actorId ?? undefined,
      fields: [
        { label: "Role", value: `${role.name} (${role.id})` },
        ...actorFields("Created by", actorId),
      ],
    });
  },
});
