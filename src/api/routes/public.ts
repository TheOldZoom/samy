import { Hono } from "hono";
import { type HttpBindings } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import type Client from "@/classes/Client";
import { publicJson } from "../http/public-response";
import { createSnapshotReader } from "../services/snapshot";
import { commandsRoute } from "./public/commands";
import { healthRoute } from "./public/health";
import { snapshotRoutes, snapshotRoute } from "./public/snapshots";
import { fail, privateJson, snowflake } from "../http/private-response";
import { showcaseDetails, showcaseJoin } from "../services/showcase";

const requests = new Map<string, { count: number; reset: number }>();

export function createPublicRoutes(client: Client, origin: string) {
  const refresh = createSnapshotReader(client);
  const app = new Hono<{
    Bindings: HttpBindings;
    Variables: { cors: Record<string, string> };
  }>();
  app.use("*", async (context, next) => {
    const request = context.req.raw;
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
      return publicJson(
        { error: { code: "method_not_allowed", message: "GET required" } },
        405,
        cors,
      );
    const ip = context.env
      ? (getConnInfo(context).remote.address ?? "unknown")
      : "unknown";
    const now = Date.now();
    const current = requests.get(ip);
    const limit =
      !current || current.reset < now
        ? { count: 1, reset: now + 60_000 }
        : { count: current.count + 1, reset: current.reset };
    requests.set(ip, limit);
    if (limit.count > 120)
      return publicJson(
        { error: { code: "rate_limited", message: "Try again later" } },
        429,
        cors,
      );
    if (requests.size > 2000)
      for (const [key, value] of requests)
        if (value.reset < now) requests.delete(key);
    if (url.search)
      return publicJson(
        {
          error: {
            code: "invalid_request",
            message: "Query parameters are not supported",
          },
        },
        400,
        cors,
      );
    context.set("cors", cors);
    await next();
  });
  app.get("/api/v1/health", (c) => healthRoute(client, c.var.cors));
  app.get("/api/v1/commands", (c) => commandsRoute(client, c.var.cors));
  app.get("/api/v1/servers/:guildId/join", async (c) => {
    const guildId = c.req.param("guildId");
    const result = snowflake(guildId)
      ? await showcaseJoin(client, guildId)
      : fail(404, "Server not found.");
    return privateJson({
      ...result,
      headers: { ...c.var.cors, "Cache-Control": "no-store" },
    });
  });
  for (const [path, key] of snapshotRoutes)
    app.get(path, (c) => snapshotRoute(key, refresh, c.var.cors));
  app.get("/api/v1/servers/:guildId", async (c) => {
    const guildId = c.req.param("guildId");
    const result = snowflake(guildId)
      ? await showcaseDetails(client, guildId)
      : fail(404, "Server not found.");
    return privateJson({
      ...result,
      headers: { ...c.var.cors, "Cache-Control": "no-store" },
    });
  });
  app.notFound((c) =>
    publicJson(
      { error: { code: "not_found", message: "Endpoint not found" } },
      404,
      c.var.cors,
    ),
  );
  app.onError((error, c) => {
    client.logger.error({ err: error }, "Website API request failed");
    return publicJson(
      {
        error: {
          code: "unavailable",
          message: "Service temporarily unavailable",
        },
      },
      503,
      c.var.cors,
    );
  });
  return app;
}
