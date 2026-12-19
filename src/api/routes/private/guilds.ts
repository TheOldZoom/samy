import { ShardClientUtil } from "discord.js";
import type Client from "@/classes/Client";
import {
  fail,
  privateJson,
  snowflake,
  type Body,
} from "../../http/private-response";
import {
  executeGuildAction,
  type GuildAction,
} from "../../services/guild-action";

export async function guildRoute(
  request: Request,
  client: Client,
  guildId: string,
  resource: string,
  body: Body,
) {
  const userId = request.headers.get("x-samy-user-id") || "";
  if (!snowflake(userId))
    return Response.json(
      { error: { message: "User ID required" } },
      { status: 400 },
    );
  if (
    request.method === "GET" &&
    ["cases", "warnings", "notes"].includes(resource)
  ) {
    const query = new URL(request.url).searchParams;
    body = {
      q: query.get("q"),
      before: query.get("before"),
      page: query.get("page"),
    };
  }
  if (request.method === "GET" && resource === "moderation-jobs")
    body = { jobId: new URL(request.url).searchParams.get("jobId") };
  if (
    request.method === "GET" &&
    [
      "log-activity",
      "invites",
      "analytics",
      "analytics-summary",
      "logs",
    ].includes(resource)
  ) {
    const query = new URL(request.url).searchParams;
    body = {
      page: query.get("page"),
      limit: query.get("limit"),
      category: query.get("category"),
      range: query.get("range"),
    };
  }
  if (request.method === "GET" && resource === "automod") {
    const query = new URL(request.url).searchParams;
    body = { view: query.get("view"), cursor: query.get("cursor"), userId: query.get("userId") };
  }
  const action: GuildAction = {
    guildId,
    userId,
    method: request.method,
    resource,
    body,
  };
  try {
    let result = await executeGuildAction(client, action);
    if (!result && client.shard) {
      const shard = ShardClientUtil.shardIdForGuildId(
        guildId,
        client.shard.count,
      );
      if (!client.shard.ids.includes(shard)) {
        result = await client.shard.broadcastEval(
          async (c, context) => {
            const api = await import("@/api/services/guild-action");
            const result = await api.executeGuildAction(c as Client, context);
            return (
              result ??
              (c.isReady() &&
              [...c.ws.shards.values()].every((shard) => shard.status === 0)
                ? {
                    status: 404,
                    error: { message: "Samy is not in that server" },
                  }
                : {
                    status: 503,
                    error: { message: "This server’s shard is unavailable" },
                  })
            );
          },
          { shard, context: action },
        );
      }
    }
    if (!result)
      result =
        client.isReady() &&
        [...client.ws.shards.values()].every((shard) => shard.status === 0)
          ? fail(404, "Samy is not in that server")
          : fail(503, "This server’s shard is unavailable");
    return privateJson(result);
  } catch (error) {
    client.logger.error({ err: error }, "Private website API failed");
    return Response.json(
      {
        error: {
          message: ["PUT", "PATCH"].includes(request.method)
            ? "Setting could not be saved"
            : "Samy couldn’t load this server",
        },
      },
      { status: 503 },
    );
  }
}
