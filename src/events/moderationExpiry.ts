import { DiscordAPIError, Events } from "discord.js";

import Event from "@/classes/Event";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { withModerationLock } from "@/utils/moderationLocks";
import { restoreJailPermissions } from "@/utils/jailPermissions";

async function expireModerationActions(client: Client) {
  const now = new Date();
  for (const row of await prisma.temporaryAction.findMany({
    where: { expiresAt: { lte: now } },
  })) {
    try {
      await withModerationLock(row.guildId, row.userId, row.type, async () => {
        const current = await prisma.temporaryAction.findUnique({
          where: { id: row.id },
        });
        if (!current || current.expiresAt > new Date()) return;
        const guild = await client.guilds.fetch(row.guildId);
        if (!guild || !current.roleId)
          throw new Error("Guild or role is unavailable");
        let member;
        try {
          member = await guild.members.fetch({ user: row.userId, force: true });
        } catch (error) {
          if (!(error instanceof DiscordAPIError && error.code === 10007))
            throw error;
        }
        if (member?.roles.cache.has(current.roleId))
          await member.roles.remove(current.roleId, "Temporary mute expired");
        if (row.type === "jail") {
          await restoreJailPermissions(guild, row.userId);
          await prisma.jailedMember.deleteMany({
            where: { guildId: row.guildId, userId: row.userId },
          });
        }
        await prisma.temporaryAction.delete({ where: { id: row.id } });
      });
    } catch (error) {
      client.logger.warn(
        { err: error, actionId: row.id },
        "Could not expire temporary role; will retry",
      );
    }
  }
  for (const row of await prisma.temporaryBan.findMany({
    where: { expiresAt: { lte: now } },
  })) {
    try {
      await withModerationLock(row.guildId, row.userId, "ban", async () => {
        const current = await prisma.temporaryBan.findUnique({
          where: { id: row.id },
        });
        if (!current || current.expiresAt > new Date()) return;
        const guild = await client.guilds.fetch(row.guildId);
        if (!guild) throw new Error("Guild is unavailable");
        try {
          await guild.members.unban(row.userId, "Temporary ban expired");
        } catch (error) {
          if (!(error instanceof DiscordAPIError && error.code === 10026))
            throw error;
        }
        await prisma.temporaryBan.delete({ where: { id: row.id } });
      });
    } catch (error) {
      client.logger.warn(
        { err: error, banId: row.id },
        "Could not expire temporary ban; will retry",
      );
    }
  }
}
export default new Event({
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    await expireModerationActions(client);
    let running = false;
    setInterval(() => {
      if (running) return;
      running = true;
      void expireModerationActions(client)
        .catch((error) =>
          client.logger.error({ err: error }, "Moderation expiry check failed"),
        )
        .finally(() => {
          running = false;
        });
    }, 60_000).unref();
  },
});
