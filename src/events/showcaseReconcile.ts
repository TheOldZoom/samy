import { Events } from "discord.js";
import Event from "@/classes/Event";
import type Client from "@/classes/Client";
import { invalidateGuildData } from "@/api/services/guild-data";
import {
  reconcileShowcaseChannel,
  restoreShowcaseInvite,
} from "@/api/services/showcase";
import prisma from "@/libs/Prisma";

async function reconcileListings(client: Client) {
  const guildIds = [...client.guilds.cache.keys()];
  const batchSize = 500;
  for (let index = 0; index < guildIds.length; index += batchSize) {
    const listings = await prisma.guildConfig.findMany({
      where: {
        guildId: { in: guildIds.slice(index, index + batchSize) },
        publicShowcaseEnabled: true,
        showcaseChannelId: { not: null },
      },
      select: {
        guildId: true,
        showcaseChannelId: true,
        showcaseInviteCode: true,
      },
    });
    for (const { guildId, showcaseChannelId, showcaseInviteCode } of listings) {
      const guild = client.guilds.cache.get(guildId);
      if (!showcaseChannelId || !guild?.available) continue;
      if (showcaseInviteCode && guild.channels.cache.has(showcaseChannelId))
        continue;

      try {
        const changed = showcaseInviteCode
          ? await reconcileShowcaseChannel(client, guildId, showcaseChannelId)
          : await restoreShowcaseInvite(guild, showcaseChannelId);
        if (changed) invalidateGuildData(guild);
      } catch (error) {
        client.logger.warn(
          { err: error, guildId },
          "Showcase invite reconciliation failed",
        );
      }
      await Bun.sleep(250);
    }
  }
}

export default new Event({
  name: Events.ClientReady,
  once: true,
  execute(client) {
    let running = false;
    const checkListings = async () => {
      if (running) return;
      running = true;
      try {
        await reconcileListings(client);
      } catch (error) {
        client.logger.warn({ err: error }, "Showcase reconciliation failed");
      } finally {
        running = false;
      }
    };
    void checkListings();
    setInterval(() => void checkListings(), 5 * 60_000).unref();
  },
});
