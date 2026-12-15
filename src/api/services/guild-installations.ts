import type { Client as DiscordClient } from "discord.js";
import type Client from "@/classes/Client";
import { fail, okay, snowflake, type Body } from "../http/private-response";

// discord.js serializes this callback for execution in each shard.
function inspectShard(client: DiscordClient, ids: string[]) {
  return {
    installed: ids.filter((id) => client.guilds.cache.has(id)),
    guilds: Object.fromEntries(
      ids.flatMap((id) => {
        const guild = client.guilds.cache.get(id);
        if (!guild) return [];
        return [
          [
            id,
            {
              banner:
                typeof guild.bannerURL === "function"
                  ? guild.bannerURL({ size: 512 })
                  : null,
              memberCount:
                typeof guild.memberCount === "number" ? guild.memberCount : 0,
            },
          ],
        ];
      }),
    ),
    complete:
      client.isReady() &&
      [...client.ws.shards.values()].every((shard) => shard.status === 0),
  };
}

export async function guildInstallations(
  client: Client,
  userId: string,
  body: Body,
) {
  const { guildIds } = body;
  if (
    !snowflake(userId) ||
    !Array.isArray(guildIds) ||
    guildIds.length > 200 ||
    !guildIds.every(snowflake)
  )
    return fail(400, "Expected an authenticated user and up to 200 server IDs");

  const ids: string[] = [...new Set(guildIds)];
  const local = inspectShard(client, ids);
  const shard = client.shard;
  const parts = shard
    ? await Promise.all(
        Array.from({ length: shard.count }, async (_, index) => {
          if (shard.ids.includes(index)) return local;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              shard.broadcastEval(inspectShard, { shard: index, context: ids }),
              new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), 2500);
              }),
            ]);
          } catch {
            return null;
          } finally {
            clearTimeout(timer);
          }
        }),
      )
    : [local];
  const installed = new Set(
    [local, ...parts].flatMap((part) => part?.installed ?? []),
  );
  const guildDetails = Object.assign(
    {},
    ...[local, ...parts].map((part) => part?.guilds ?? {}),
  ) as Record<string, { banner: string | null; memberCount: number }>;
  const complete = parts.length > 0 && parts.every((part) => part?.complete);
  return okay(
    Object.fromEntries(
      ids.map((id) => [
        id,
        {
          installation: installed.has(id)
            ? "installed"
            : complete
              ? "uninstalled"
              : "unknown",
          banner: guildDetails[id]?.banner ?? null,
          memberCount: guildDetails[id]?.memberCount ?? null,
        },
      ]),
    ),
  );
}
