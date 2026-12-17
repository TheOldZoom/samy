import { Events } from "discord.js";
import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";

export default new Event({
  name: Events.GuildDelete,
  execute: async (client, guild) => {
    await prisma.guildEvent
      .deleteMany({ where: { guildId: guild.id } })
      .catch(() => null);
    await prisma.guildLogEvent
      .deleteMany({ where: { guildId: guild.id } })
      .catch(() => null);
    await prisma.guildLogWebhook
      .deleteMany({ where: { guildId: guild.id } })
      .catch(() => null);
    await prisma.guildInviteJoin
      .deleteMany({ where: { guildId: guild.id } })
      .catch(() => null);
  },
});
