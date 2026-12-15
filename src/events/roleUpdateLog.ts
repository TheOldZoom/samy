import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.GuildRoleUpdate,
  execute: async (client, before, after) => {
    const changes: string[] = [];
    if (before.name !== after.name)
      changes.push(`**Name:** ${before.name} → ${after.name}`);
    if (before.hexColor !== after.hexColor)
      changes.push(`**Color:** ${before.hexColor} → ${after.hexColor}`);
    if (before.permissions.bitfield !== after.permissions.bitfield)
      changes.push("**Permissions:** changed");
    if (!changes.length) return;
    await sendServerLog(
      client,
      after.guild,
      "roles",
      "Role updated",
      `**Role:** ${after.name}\n${changes.join("\n")}`,
    );
  },
});
