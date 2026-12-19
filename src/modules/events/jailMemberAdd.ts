import { Events } from "discord.js";
import Event from "@/classes/Event";
import { isModuleEnabled } from "@/modules/settings";
import prisma from "@/libs/Prisma";
import { withModerationLock } from "@/utils/moderationLocks";

export default new Event({
  name: Events.GuildMemberAdd,
  async execute(client, member) {
    await withModerationLock(member.guild.id, member.id, "jail", async () => {
      const jailed = await prisma.jailedMember.findUnique({
        where: {
          guildId_userId: { guildId: member.guild.id, userId: member.id },
        },
      });
      if (!jailed || !(await isModuleEnabled(member.guild.id, "moderation")))
        return;
      await member.roles
        .add(jailed.roleId, "Reapplying jail on rejoin")
        .catch((error) => {
          client.logger.warn(
            { err: error, guildId: member.guild.id, userId: member.id },
            "Could not reapply jail on rejoin",
          );
        });
    });
  },
});
