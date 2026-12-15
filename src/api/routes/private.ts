import { Hono } from "hono";
import type Client from "@/classes/Client";
import {
  authorizePrivateRequest,
  readPrivateBody,
} from "../http/private-request";
import {
  fail,
  privateJson,
  snowflake,
  type Body,
} from "../http/private-response";
import { guildInstallations } from "../services/guild-installations";
import { guildRoute } from "./private/guilds";
import { messagePreviewRoute } from "./private/message-preview";

export function createPrivateRoutes(client: Client) {
  const app = new Hono<{ Variables: { body: Body } }>();
  app.onError((error, c) => {
    client.logger.error({ err: error }, "Private website API failed");
    return c.json(
      { error: { message: "Samy's service is unavailable" } },
      503,
      {
        "Cache-Control": "private, no-store",
      },
    );
  });
  app.use("*", async (c, next) => {
    const unauthorized = authorizePrivateRequest(c.req.raw);
    if (unauthorized) {
      c.res = unauthorized;
    } else {
      const body = await readPrivateBody(c.req.raw);
      if (body instanceof Response) {
        c.res = body;
      } else {
        c.set("body", body);
        await next();
      }
    }
    c.res.headers.set("Cache-Control", "private, no-store");
  });
  app.post("/messages/preview", (c) => messagePreviewRoute(c.var.body));
  app.post("/guilds/installations", async (c) =>
    privateJson(
      await guildInstallations(
        client,
        c.req.header("x-samy-user-id") ?? "",
        c.var.body,
      ),
    ),
  );
  app.all("/guilds/:guildId/:resource?", (c) => {
    const { guildId, resource } = c.req.param();
    if (!snowflake(guildId)) return privateJson(fail(404, "Not found"));
    return guildRoute(
      c.req.raw,
      client,
      guildId,
      resource || "guild",
      c.var.body,
    );
  });
  app.all("*", () => privateJson(fail(404, "Not found")));
  return app;
}
