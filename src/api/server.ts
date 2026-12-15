import { Hono } from "hono";
import { serve, type HttpBindings } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import type Client from "@/classes/Client";
import { createPrivateRoutes } from "./routes/private";
import { createPublicRoutes } from "./routes/public";
import { purgeVerificationData } from "./services/verification";

const verificationCleanupIntervalMs = 24 * 60 * 60_000;

export function createWebsiteApi(client: Client, origin: string) {
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use("*", async (context, next) => {
    const startedAt = performance.now();
    await next();
    const url = new URL(context.req.url);
    const status = context.res.status;
    const remoteAddress = context.env
      ? getConnInfo(context).remote.address
      : undefined;
    const data = {
      method: context.req.method,
      path: url.pathname,
      status,
      durationMs: Math.round(performance.now() - startedAt),
      remoteAddress,
    };
    if (status >= 500) {
      client.logger?.error(data, "Website API request completed");
    } else if (status >= 400) {
      client.logger?.warn(data, "Website API request completed");
    } else {
      client.logger?.debug(data, "Website API request completed");
    }
  });
  return app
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
  const cleanupVerificationData = () => {
    void purgeVerificationData().catch((error: unknown) => {
      client.logger.error(
        { err: error },
        "Could not clean up expired verification data",
      );
    });
  };
  cleanupVerificationData();
  const cleanupInterval = setInterval(
    cleanupVerificationData,
    verificationCleanupIntervalMs,
  );
  cleanupInterval.unref();
  server.setTimeout(60_000);
  server.on("error", (error) => {
    client.logger.error({ err: error }, "Website API listener failed");
  });
  return () => {
    clearInterval(cleanupInterval);
    server.close();
    if ("closeIdleConnections" in server) server.closeIdleConnections();
  };
}
