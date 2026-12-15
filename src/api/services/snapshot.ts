import type { Client as DiscordClient } from "discord.js";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { showcaseListingFields, showcaseListingSelect } from "./showcase";

type Snapshot = {
  stats: Record<string, unknown>;
  status: Record<string, unknown>;
  servers: unknown[];
  popular: unknown[];
  updatedAt: string;
};
const ttl = 30_000;

// Discord serializes this callback for execution in each shard process.
const collectShard = (client: DiscordClient) => ({
  guilds: [...client.guilds.cache.values()].map((guild) => ({
    id: guild.id,
    name: guild.name,
    icon: guild.iconURL({ size: 128 }),
    banner: guild.bannerURL({ size: 512 }),
    description: guild.description ?? null,
    memberCount: guild.memberCount,
    channelCount: guild.channels.cache.size,
  })),
  latency: client.ws.ping,
  shardCount: client.ws.shards.size,
  activeShards: [...client.ws.shards.values()].filter(
    (shard) => shard.status === 0,
  ).length,
  uptimeSeconds: Math.floor(process.uptime()),
  online: client.isReady(),
  shards: [...client.ws.shards.values()].map((shard) => ({
    id: shard.id,
    online: shard.status === 0,
    gatewayLatencyMs:
      Number.isFinite(shard.ping) && shard.ping >= 0
        ? Math.round(shard.ping)
        : null,
    uptimeSeconds: Math.floor(process.uptime()),
    serverCount: client.guilds.cache.filter(
      (guild) => guild.shardId === shard.id,
    ).size,
    aggregateMemberCount: client.guilds.cache
      .filter((guild) => guild.shardId === shard.id)
      .reduce((n, guild) => n + guild.memberCount, 0),
  })),
});

export function createSnapshotReader(client: Client) {
  let snapshot: Snapshot | null = null;
  let lastRefresh = 0;
  let pending: Promise<Snapshot> | null = null;

  async function refresh(): Promise<Snapshot> {
    if (snapshot && Date.now() - lastRefresh < ttl) return snapshot;
    if (pending) return pending;
    pending = (async () => {
      const parts = client.shard
        ? await Promise.race([
            client.shard.broadcastEval(collectShard),
            new Promise<never>((_, reject) =>
              setTimeout(
                () => reject(new Error("Shard aggregation timeout")),
                3000,
              ),
            ),
          ])
        : [collectShard(client)];
      const guilds = parts.flatMap((part) => part.guilds);
      const shardCount = parts.reduce((sum, part) => sum + part.shardCount, 0);
      const activeShards = parts.reduce(
        (sum, part) => sum + part.activeShards,
        0,
      );
      const online = parts.every((part) => part.online);
      const gatewayLatencyMs =
        online &&
        parts.every(
          (part) => Number.isFinite(part.latency) && part.latency >= 0,
        )
          ? Math.round(
              parts.reduce((sum, part) => sum + part.latency, 0) / parts.length,
            )
          : null;
      const uptimeSeconds = Math.min(
        ...parts.map((part) => part.uptimeSeconds),
      );
      const listed = await Promise.race([
        prisma.guildConfig.findMany({
          where: { publicShowcaseEnabled: true },
          select: {
            guildId: true,
            ...showcaseListingSelect,
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Database timeout")), 3000),
        ),
      ]).catch((error) => {
        client.logger.warn({ err: error }, "Showcase lookup failed");
        return [];
      });
      const allowed = new Map(listed.map((entry) => [entry.guildId, entry]));
      const servers = guilds
        .flatMap(({ channelCount, ...publicGuild }) => {
          const listing = allowed.get(publicGuild.id);
          if (!listing) return [];
          return [
            {
              ...publicGuild,
              ...showcaseListingFields(listing),
            },
          ];
        })
        .sort((a, b) => b.memberCount - a.memberCount);
      const usage = await prisma.commandUsage
        .findMany({ orderBy: { count: "desc" }, take: 10 })
        .catch((error) => {
          client.logger.warn({ err: error }, "Usage lookup failed");
          return [];
        });
      const total = await prisma.commandUsage
        .aggregate({ _sum: { count: true } })
        .catch(() => null);
      const next: Snapshot = {
        stats: {
          serverCount: guilds.length,
          aggregateMemberCount: guilds.reduce(
            (n, guild) => n + guild.memberCount,
            0,
          ),
          memberCountLabel:
            "Sum of server member counts, including people in multiple servers",
          channelCount: guilds.reduce((n, guild) => n + guild.channelCount, 0),
          channelCountLabel: "Cached channels",
          commandCount: [...client.commands.values()].filter(
            (command) => command.name !== "debug",
          ).length,
          uptimeSeconds,
          gatewayLatencyMs,
          shardCount,
          activeShards,
          commandExecutions: total?._sum.count?.toString() ?? null,
        },
        status: {
          online,
          applicationId: client.user?.id ?? null,
          gatewayConnected: online,
          apiAvailable: true,
          gatewayLatencyMs,
          uptimeSeconds,
          shardCount,
          activeShards,
          shards: parts
            .flatMap((part) => part.shards)
            .sort((a, b) => a.id - b.id),
        },
        servers,
        popular: usage.map((row) => ({
          name: row.commandKey.replaceAll(":", " "),
          count: row.count.toString(),
        })),
        updatedAt: new Date().toISOString(),
      };
      snapshot = next;
      lastRefresh = Date.now();
      return next;
    })();
    try {
      return await pending;
    } finally {
      pending = null;
    }
  }

  return refresh;
}
