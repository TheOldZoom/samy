import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.GuildRoleDelete,
  execute: async (client, role) => {
    await sendServerLog(
      client,
      role.guild,
      "roles",
      "Role deleted",
      `**Role:** ${role.name} (${role.id})`,
    );
  },
});
