import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";

export default new Event({
  name: Events.GuildMemberUpdate,
  execute: async (client, oldMember, newMember) => {
    if (oldMember.nickname !== newMember.nickname)
      await sendServerLog(
        client,
        newMember.guild,
        "members",
        "Nickname changed",
        `**Member:** <@${newMember.id}>\n**Before:** ${oldMember.nickname ?? "*None*"}\n**After:** ${newMember.nickname ?? "*None*"}`,
        { targetId: newMember.id },
      );
    const added = newMember.roles.cache.filter(
      (role) => !oldMember.roles.cache.has(role.id),
    );
    for (const role of added.values())
      await sendServerLog(
        client,
        newMember.guild,
        "members",
        "Role added",
        `**Member:** <@${newMember.id}>\n**Role:** ${role.name}`,
        { targetId: newMember.id },
      );
    const removed = oldMember.roles.cache.filter(
      (role) => !newMember.roles.cache.has(role.id),
    );
    for (const role of removed.values())
      await sendServerLog(
        client,
        newMember.guild,
        "members",
        "Role removed",
        `**Member:** <@${newMember.id}>\n**Role:** ${role.name}`,
        { targetId: newMember.id },
      );
    if (
      oldMember.communicationDisabledUntilTimestamp !==
      newMember.communicationDisabledUntilTimestamp
    ) {
      const until = newMember.communicationDisabledUntilTimestamp;
      const active = Boolean(until && until > Date.now());
      await sendServerLog(
        client,
        newMember.guild,
        "members",
        active ? "Member timed out" : "Timeout removed",
        `**Member:** <@${newMember.id}>${active && until ? `\n**Until:** <t:${Math.floor(until / 1000)}:F>` : ""}`,
        { targetId: newMember.id },
      );
    }
    if (oldMember.user.username !== newMember.user.username)
      await sendServerLog(
        client,
        newMember.guild,
        "members",
        "Username changed",
        `**Member:** <@${newMember.id}>\n**Before:** ${oldMember.user.username}\n**After:** ${newMember.user.username}`,
        { targetId: newMember.id },
      );
    if (oldMember.user.avatar !== newMember.user.avatar)
      await sendServerLog(
        client,
        newMember.guild,
        "members",
        "Avatar changed",
        `**Member:** <@${newMember.id}>`,
        { targetId: newMember.id },
      );
  },
});
