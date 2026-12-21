import { Hono } from "hono";
import type Client from "@/classes/Client";
import {
  authorizePrivateRequest,
  readPrivateBody,
} from "../http/private-request";
import {
  fail,
  okay,
  privateJson,
  snowflake,
  type Body,
} from "../http/private-response";
import { guildInstallations } from "../services/guild-installations";
import {
  discordUserGuilds,
  exchangeDiscordCode,
  exchangeDiscordVerificationCode,
} from "../services/discord-website";
import { userSettings } from "../services/user-settings";
import {
  getWebsiteFamily,
  getWebsiteProfile,
  recordWebsiteSignIn,
  websiteProfileSession,
} from "../services/website-profile";
import { guildRoute } from "./private/guilds";
import { musicRoute } from "./private/music";
import { messagePreviewRoute } from "./private/message-preview";
import {
  completeVerification,
  inspectVerificationToken,
} from "../services/verification";

export function createPrivateRoutes(client: Client) {
  const app = new Hono<{ Variables: { body: Body } }>();
  app.onError((error, c) => {
    client.logger.error({ err: error }, "Private website API failed");
    c.header("Cache-Control", "private, no-store");
    return c.json({ error: { message: "Samy's service is unavailable" } }, 503);
  });
  app.use("*", async (c, next) => {
    const unauthorized = authorizePrivateRequest(c.req.raw);
    if (unauthorized) {
      if (c.req.path.endsWith("/auth/discord/exchange"))
        client.logger.warn(
          { status: unauthorized.status },
          "Discord OAuth exchange rejected by private API authentication",
        );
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
  app.post("/auth/discord/exchange", async (c) => {
    if (!process.env.WEBSITE_API_SECRET) {
      client.logger.error(
        { reason: "WEBSITE_API_SECRET is not configured" },
        "Discord OAuth exchange is disabled",
      );
      return privateJson(
        fail(503, "Discord sign-in requires private API authentication"),
      );
    }
    const result = await exchangeDiscordCode(c.var.body);
    if ("exchange" in result) {
      const { user, accessToken, expiresIn } = result.exchange;
      await recordWebsiteSignIn(user);
      return privateJson(
        okay({
          user: { id: user.id, username: user.username, avatar: user.avatar },
          accessToken,
          expiresIn,
        }),
      );
    }
    if (result.status >= 500)
      client.logger.error(
        { status: result.status, reason: result.error?.message },
        "Discord OAuth exchange failed",
      );
    else if (result.status !== 200)
      client.logger.warn(
        { status: result.status, reason: result.error?.message },
        "Discord OAuth exchange rejected",
      );
    return privateJson(result);
  });
  app.post("/verification/inspect", async (c) => {
    if (!process.env.WEBSITE_API_SECRET)
      return privateJson(
        fail(503, "Verification requires private API authentication"),
      );
    return privateJson(await inspectVerificationToken(c.var.body));
  });
  app.post("/verification/discord/exchange", async (c) => {
    if (!process.env.WEBSITE_API_SECRET)
      return privateJson(
        fail(503, "Verification requires private API authentication"),
      );
    return privateJson(await exchangeDiscordVerificationCode(c.var.body));
  });
  app.post("/verification/complete", async (c) => {
    if (!process.env.WEBSITE_API_SECRET)
      return privateJson(
        fail(503, "Verification requires private API authentication"),
      );
    return privateJson(await completeVerification(client, c.var.body));
  });
  app.post("/users/guilds", async (c) => {
    if (!process.env.WEBSITE_API_SECRET)
      return privateJson(
        fail(503, "Discord server access requires private API authentication"),
      );
    return privateJson(
      await discordUserGuilds(c.req.header("x-samy-user-id") ?? "", c.var.body),
    );
  });
  app.post("/guilds/installations", async (c) =>
    privateJson(
      await guildInstallations(
        client,
        c.req.header("x-samy-user-id") ?? "",
        c.var.body,
      ),
    ),
  );
  app.use("/users/*", async (c, next) => {
    if (!process.env.WEBSITE_API_SECRET)
      return privateJson(
        fail(503, "Account access requires private API authentication"),
      );
    await next();
  });
  app.post("/users/profile/session", async (c) =>
    privateJson(
      await websiteProfileSession(
        c.req.header("x-samy-user-id") ?? "",
        c.var.body,
      ),
    ),
  );
  app.get("/users/profile/:userId", async (c) =>
    privateJson(
      await getWebsiteProfile(
        c.req.param("userId"),
        c.req.header("x-samy-user-id") ?? "",
      ),
    ),
  );
  app.get("/users/profile/:userId/family", async (c) =>
    privateJson(await getWebsiteFamily(c.req.param("userId"))),
  );
  app.all("/users/settings", async (c) =>
    privateJson(
      await userSettings(
        c.req.header("x-samy-user-id") ?? "",
        c.req.method,
        c.var.body,
      ),
    ),
  );
  app.all("/users/music/:resource?", async (c) =>
    privateJson(
      await musicRoute(
        c.req.header("x-samy-user-id") ?? "",
        c.req.method,
        c.req.param("resource") ?? "",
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
