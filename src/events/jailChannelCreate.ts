import { Events } from "discord.js";
import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import { applyJailOverwrite } from "@/utils/jailPermissions";
import { withModerationLock } from "@/utils/moderationLocks";

export default new Event({
  name: Events.ChannelCreate,
  async execute(client, channel) {
    if (!("guild" in channel) || !("permissionOverwrites" in channel)) return;
    const rows = await prisma.jailedMember.findMany({
      where: { guildId: channel.guild.id },
    });
    const config = await prisma.moderationConfig.findUnique({
      where: { guildId: channel.guild.id },
    });
    for (const row of rows) {
      try {
        await withModerationLock(
          channel.guild.id,
          row.userId,
          "jail",
          async () => {
            const current = await prisma.jailedMember.findUnique({
              where: {
                guildId_userId: {
                  guildId: channel.guild.id,
                  userId: row.userId,
                },
              },
            });
            if (current)
              await applyJailOverwrite(
                channel,
                row.userId,
                config?.jailChannelId ?? "",
              );
          },
        );
      } catch (error) {
        client.logger.warn(
          { err: error, channelId: channel.id, userId: row.userId },
          "Could not isolate jailed member in new channel",
        );
      }
    }
  },
});
