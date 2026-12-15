import { Hono } from "hono";
import { serve, type HttpBindings } from "@hono/node-server";
import type Client from "@/classes/Client";
import { createPrivateRoutes } from "./routes/private";
import { createPublicRoutes } from "./routes/public";

export function createWebsiteApi(client: Client, origin: string) {
  return new Hono<{ Bindings: HttpBindings }>()
    .route("/internal/v1", createPrivateRoutes(client))
    .route("/", createPublicRoutes(client, origin));
}

export function startWebsiteApi(client: Client) {
  const port = Number(process.env.WEBSITE_API_PORT ?? 8787);
  const hostname = process.env.WEBSITE_API_HOST ?? "127.0.0.1";
  const origin = process.env.WEBSITE_ORIGIN ?? "https://samy.zoomhub.xyz";
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid WEBSITE_API_PORT");

  const app = createWebsiteApi(client, origin);
  const server = serve({ fetch: app.fetch, hostname, port }, () => {
    client.logger.info({ hostname, port }, "Website API listening");
  });
  server.setTimeout(10_000);
  server.on("error", (error) => {
    client.logger.error({ err: error }, "Website API listener failed");
  });
  return () => {
    server.close();
    if ("closeIdleConnections" in server) server.closeIdleConnections();
  };
}
