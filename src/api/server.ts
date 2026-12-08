import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";

type Snapshot = {
  stats: Record<string, unknown>;
  status: Record<string, unknown>;
  servers: unknown[];
  popular: unknown[];
  updatedAt: string;
};
const ttl = 30_000;
const requests = new Map<string, { count: number; reset: number }>();

export function startWebsiteApi(client: Client) {
  const port = Number(process.env.WEBSITE_API_PORT ?? 8787);
  const hostname = process.env.WEBSITE_API_HOST ?? "127.0.0.1";
  const origin = process.env.WEBSITE_ORIGIN ?? "https://samy.zoomhub.xyz";
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid WEBSITE_API_PORT");
  let snapshot: Snapshot | null = null;
  let lastRefresh = 0;
  let pending: Promise<Snapshot> | null = null;

  async function refresh(): Promise<Snapshot> {
    if (snapshot && Date.now() - lastRefresh < ttl) return snapshot;
    if (pending) return pending;
    pending = (async () => {
      const local = () => ({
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
      });
      const parts = client.shard
        ? await Promise.race([
            client.shard.broadcastEval((c) => ({
              guilds: [...c.guilds.cache.values()].map((guild) => ({
                id: guild.id,
                name: guild.name,
                icon: guild.iconURL({ size: 128 }),
                banner: guild.bannerURL({ size: 512 }),
                description: guild.description ?? null,
                memberCount: guild.memberCount,
                channelCount: guild.channels.cache.size,
              })),
              latency: c.ws.ping,
              shardCount: c.ws.shards.size,
              activeShards: [...c.ws.shards.values()].filter(
                (shard) => shard.status === 0,
              ).length,
              uptimeSeconds: Math.floor(process.uptime()),
              online: c.isReady(),
            })),
            new Promise<never>((_, reject) =>
              setTimeout(
                () => reject(new Error("Shard aggregation timeout")),
                3000,
              ),
            ),
          ])
        : [local()];
      const guilds = parts.flatMap((part) => part.guilds);
      const shardCount = parts.reduce((sum, part) => sum + part.shardCount, 0);
      const activeShards = parts.reduce(
        (sum, part) => sum + part.activeShards,
        0,
      );
      const online = parts.every((part) => part.online);
      const gatewayLatencyMs = online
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
          select: { guildId: true },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Database timeout")), 3000),
        ),
      ]).catch((error) => {
        client.logger.warn({ err: error }, "Showcase lookup failed");
        return [];
      });
      const allowed = new Set(listed.map((entry) => entry.guildId));
      const servers = guilds
        .filter((guild) => allowed.has(guild.id))
        .map(({ channelCount, ...publicGuild }) => publicGuild)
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

  function json(
    data: unknown,
    status = 200,
    extra: Record<string, string> = {},
  ) {
    return Response.json(data, {
      status,
      headers: {
        "Cache-Control": "public, max-age=15",
        "X-Content-Type-Options": "nosniff",
        ...extra,
      },
    });
  }
  const server = Bun.serve({
    hostname,
    port,
    idleTimeout: 10,
    async fetch(request, server) {
      const url = new URL(request.url);
      const cors: Record<string, string> =
        request.headers.get("origin") === origin
          ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
          : {};
      if (request.method === "OPTIONS")
        return new Response(null, {
          status: 204,
          headers: { ...cors, "Access-Control-Allow-Methods": "GET, OPTIONS" },
        });
      if (request.method !== "GET")
        return json(
          { error: { code: "method_not_allowed", message: "GET required" } },
          405,
          cors,
        );
      const ip = server.requestIP(request)?.address ?? "unknown";
      const now = Date.now();
      const current = requests.get(ip);
      const limit =
        !current || current.reset < now
          ? { count: 1, reset: now + 60_000 }
          : { count: current.count + 1, reset: current.reset };
      requests.set(ip, limit);
      if (limit.count > 120)
        return json(
          { error: { code: "rate_limited", message: "Try again later" } },
          429,
          cors,
        );
      if (requests.size > 2000)
        for (const [key, value] of requests)
          if (value.reset < now) requests.delete(key);
      if (url.search)
        return json(
          {
            error: {
              code: "invalid_request",
              message: "Query parameters are not supported",
            },
          },
          400,
          cors,
        );
      if (url.pathname === "/api/v1/health")
        return json(
          {
            data: { alive: true, ready: client.isReady() },
            updatedAt: new Date().toISOString(),
          },
          client.isReady() ? 200 : 503,
          cors,
        );
      if (
        ![
          "/api/v1/stats",
          "/api/v1/status",
          "/api/v1/commands",
          "/api/v1/servers/popular",
          "/api/v1/commands/popular",
        ].includes(url.pathname)
      )
        return json(
          { error: { code: "not_found", message: "Endpoint not found" } },
          404,
          cors,
        );
      try {
        if (url.pathname === "/api/v1/commands")
          return json(
            {
              data: [...client.commands.values()]
                .filter((command) => command.name !== "debug")
                .map((command) => ({
                  name: command.name,
                  description: command.data.description,
                  category: command.category,
                  options: command.data.options ?? [],
                  permissions: command.data.default_member_permissions ?? null,
                  cooldown: command.cooldown ?? null,
                  cooldowns: Object.fromEntries([
                    ...[...command.subcommands.values()].map((sub) => [
                      sub.name,
                      sub.cooldown,
                    ]),
                    ...[...command.subcommandGroups.values()].flatMap((group) =>
                      [...group.subcommands.values()].map((sub) => [
                        `${group.name} ${sub.name}`,
                        sub.cooldown,
                      ]),
                    ),
                  ]),
                }))
                .sort((a, b) => a.name.localeCompare(b.name)),
              updatedAt: new Date().toISOString(),
            },
            200,
            cors,
          );
        const data = await Promise.race([
          refresh(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Request timeout")), 5000),
          ),
        ]);
        const key =
          url.pathname === "/api/v1/stats"
            ? "stats"
            : url.pathname === "/api/v1/status"
              ? "status"
              : url.pathname === "/api/v1/servers/popular"
                ? "servers"
                : "popular";
        return json({ data: data[key], updatedAt: data.updatedAt }, 200, cors);
      } catch (error) {
        client.logger.error({ err: error }, "Website API request failed");
        return json(
          {
            error: {
              code: "unavailable",
              message: "Service temporarily unavailable",
            },
          },
          503,
          cors,
        );
      }
    },
  });
  client.logger.info({ hostname, port }, "Website API listening");
  return () => server.stop();
}
