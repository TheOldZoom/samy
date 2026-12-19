import { Events } from "discord.js";
import Event from "@/classes/Event";
import { isModuleEnabled } from "@/modules/settings";
import prisma from "@/libs/Prisma";
import { applyJailOverwrite } from "@/utils/jailPermissions";

export default new Event({
  name: Events.ChannelCreate,
  async execute(client, channel) {
    if (!("guild" in channel) || !("permissionOverwrites" in channel)) return;
    const config = await prisma.moderationConfig.findUnique({
      where: { guildId: channel.guild.id },
    });
    if (
      !config?.jailRoleId ||
      !(await isModuleEnabled(channel.guild.id, "moderation"))
    )
      return;
    try {
      await applyJailOverwrite(
        channel,
        config.jailRoleId,
        config.jailChannelId ?? "",
      );
    } catch (error) {
      client.logger.warn(
        { err: error, channelId: channel.id, roleId: config.jailRoleId },
        "Could not isolate jail role in new channel",
      );
    }
  },
});
