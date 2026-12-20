import { describe, expect, spyOn, test } from "bun:test";
import {
  ChannelType,
  PermissionsBitField,
  PermissionFlagsBits,
} from "discord.js";
import Client from "@/classes/Client";
import { buildScriptMessage } from "@/libs/scripting";
import { TIME_ZONES } from "@/utils/timezone";
import { createWebsiteApi } from "./server";
import { exchangeDiscordCode } from "./services/discord-website";
import { executeGuildAction } from "./services/guild-action";
import { lockdownRetryAt } from "./services/lockdown-action";

const secret = "test-private-api-secret-at-least-24-characters";
const guildId = "123456789012345678";
const userId = "234567890123456789";

describe("lockdown rate limit", () => {
  test("allows fewer than five changes in an hour", () => {
    const now = Date.now();
    expect(
      lockdownRetryAt(
        Array.from({ length: 4 }, (_, index) => new Date(now - index * 1000)),
        now,
      ),
    ).toBeNull();
  });

  test("releases the server limit when its oldest of five changes expires", () => {
    const now = Date.now();
    const recentChanges = Array.from(
      { length: 5 },
      (_, index) => new Date(now - (index + 1) * 60_000),
    );
    expect(lockdownRetryAt(recentChanges, now)).toBe(now + 55 * 60_000);
    expect(
      lockdownRetryAt(
        [new Date(now - 60 * 60_000), ...recentChanges.slice(1)],
        now,
      ),
    ).toBeNull();
  });
});

describe("private website API", () => {
  test("requires a shared secret for Discord proxy endpoints", async () => {
    const previousSecret = process.env.WEBSITE_API_SECRET;
    delete process.env.WEBSITE_API_SECRET;
    try {
      const response = await createWebsiteApi(
        {} as Client,
        "http://localhost",
      ).request(
        new Request("http://localhost/internal/v1/users/guilds", {
          method: "POST",
          body: JSON.stringify({ accessToken: "user-token" }),
        }),
      );
      expect(response.status).toBe(503);
    } finally {
      if (previousSecret === undefined) delete process.env.WEBSITE_API_SECRET;
      else process.env.WEBSITE_API_SECRET = previousSecret;
    }
  });

  test("exchanges Discord login codes and loads identity in the bot API", async () => {
    const previous = {
      apiSecret: process.env.WEBSITE_API_SECRET,
      clientId: process.env.DISCORD_CLIENT_ID,
      clientSecret: process.env.DISCORD_CLIENT_SECRET,
    };
    process.env.WEBSITE_API_SECRET = secret;
    process.env.DISCORD_CLIENT_ID = "discord-app-id";
    process.env.DISCORD_CLIENT_SECRET = "discord-app-secret";
    const discordFetch = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "oauth-access-token",
            expires_in: 3600,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: userId,
            username: "Sam",
            avatar: "avatar-hash",
            global_name: "Samy User",
            banner: "a_abcdef",
            accent_color: 0,
          }),
          { status: 200 },
        ),
      );
    const client = {
      logger: { error() {}, warn() {}, debug() {} },
    } as unknown as Client;
    try {
      const app = createWebsiteApi(client, "http://localhost");
      const response = await exchangeDiscordCode({
        code: "single-use-code",
        redirectUri: "http://localhost:3000/api/auth/callback",
      });
      expect(response).toEqual({
        exchange: {
          user: {
            id: userId,
            username: "Sam",
            avatar: "avatar-hash",
            displayName: "Samy User",
            banner: "a_abcdef",
            accentColor: 0,
          },
          accessToken: "oauth-access-token",
          expiresIn: 3600,
        },
      });
      expect(discordFetch).toHaveBeenCalledTimes(2);
      expect(discordFetch.mock.calls[0]?.[0]).toBe(
        "https://discord.com/api/v10/oauth2/token",
      );
      expect(discordFetch.mock.calls[1]?.[0]).toBe(
        "https://discord.com/api/v10/users/@me",
      );

      const invalidRedirect = await app.request(
        "http://localhost/internal/v1/auth/discord/exchange",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}` },
          body: JSON.stringify({
            code: "single-use-code",
            redirectUri: "https://attacker.example/api/auth/callback",
          }),
        },
      );
      expect(invalidRedirect.status).toBe(400);
      expect(discordFetch).toHaveBeenCalledTimes(2);
    } finally {
      discordFetch.mockRestore();
      if (previous.apiSecret === undefined)
        delete process.env.WEBSITE_API_SECRET;
      else process.env.WEBSITE_API_SECRET = previous.apiSecret;
      if (previous.clientId === undefined) delete process.env.DISCORD_CLIENT_ID;
      else process.env.DISCORD_CLIENT_ID = previous.clientId;
      if (previous.clientSecret === undefined)
        delete process.env.DISCORD_CLIENT_SECRET;
      else process.env.DISCORD_CLIENT_SECRET = previous.clientSecret;
    }
  });

  test("loads manageable Discord servers inside the bot API", async () => {
    const previousSecret = process.env.WEBSITE_API_SECRET;
    process.env.WEBSITE_API_SECRET = secret;
    const discordFetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: guildId,
            name: "Managed server",
            icon: "icon-hash",
            banner: "banner-hash",
            approximate_member_count: 120,
            permissions: "32",
            owner: false,
          },
          {
            id: "345678901234567890",
            name: "No access",
            icon: null,
            permissions: "0",
            owner: false,
          },
          {
            id: "456789012345678901",
            name: "Owned server",
            icon: null,
            permissions: "0",
            owner: true,
          },
        ]),
        { status: 200 },
      ),
    );
    try {
      const response = await createWebsiteApi(
        {} as Client,
        "http://localhost",
      ).request("http://localhost/internal/v1/users/guilds", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-Samy-User-Id": userId,
        },
        body: JSON.stringify({ accessToken: "oauth-access-token" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: {
          guilds: [
            {
              id: guildId,
              name: "Managed server",
              icon: "icon-hash",
              banner: "banner-hash",
              approximate_member_count: 120,
              permissions: "32",
              owner: false,
            },
            {
              id: "456789012345678901",
              name: "Owned server",
              icon: null,
              banner: null,
              permissions: "0",
              owner: true,
            },
          ],
        },
      });
      expect(discordFetch).toHaveBeenCalledTimes(1);
      expect(discordFetch.mock.calls[0]?.[0]).toBe(
        "https://discord.com/api/v10/users/@me/guilds?limit=200&with_counts=true",
      );
      expect(discordFetch.mock.calls[0]?.[1]?.headers).toEqual({
        Authorization: "Bearer oauth-access-token",
      });
    } finally {
      discordFetch.mockRestore();
      if (previousSecret === undefined) delete process.env.WEBSITE_API_SECRET;
      else process.env.WEBSITE_API_SECRET = previousSecret;
    }
  });

  test("caches each Discord server list for five minutes", async () => {
    const previousSecret = process.env.WEBSITE_API_SECRET;
    process.env.WEBSITE_API_SECRET = secret;
    const cacheUserId = "567890123456789012";
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now);
    const discordFetch = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: guildId,
              name: "Managed server",
              icon: null,
              permissions: "32",
              owner: false,
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: guildId,
              name: "Managed server",
              icon: null,
              permissions: "32",
              owner: false,
            },
          ]),
          { status: 200 },
        ),
      );
    const app = createWebsiteApi({} as Client, "http://localhost");
    const lookup = (accessToken: string) =>
      app.request("http://localhost/internal/v1/users/guilds", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-Samy-User-Id": cacheUserId,
        },
        body: JSON.stringify({ accessToken }),
      });

    try {
      expect((await lookup("first-login-token")).status).toBe(200);
      expect((await lookup("second-login-token")).status).toBe(200);
      expect(discordFetch).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(now + 5 * 60 * 1000 + 1);
      expect((await lookup("second-login-token")).status).toBe(200);
      expect(discordFetch).toHaveBeenCalledTimes(2);
    } finally {
      discordFetch.mockRestore();
      clock.mockRestore();
      if (previousSecret === undefined) delete process.env.WEBSITE_API_SECRET;
      else process.env.WEBSITE_API_SECRET = previousSecret;
    }
  });

  test("provides unique timezone options", () => {
    expect(new Set(TIME_ZONES).size).toBe(TIME_ZONES.length);
  });

  test("rejects requests without the shared secret when one is configured", async () => {
    process.env.WEBSITE_API_SECRET = secret;
    const response = await createWebsiteApi(
      {} as Client,
      "http://localhost",
    ).request(
      new Request("http://localhost/internal/v1/messages/preview", {
        method: "POST",
        body: JSON.stringify({ script: "Hello" }),
      }),
    );
    expect(response.status).toBe(401);
  });

  test("allows private requests without a shared secret when none is configured", async () => {
    const previousSecret = process.env.WEBSITE_API_SECRET;
    delete process.env.WEBSITE_API_SECRET;
    try {
      const response = await createWebsiteApi(
        {} as Client,
        "http://localhost",
      ).request(
        new Request("http://localhost/internal/v1/messages/preview", {
          method: "POST",
          body: JSON.stringify({
            script: "{embed}$v{title: Hello}$v{description: World}",
          }),
        }),
      );
      expect(response.status).toBe(200);
    } finally {
      if (previousSecret === undefined) delete process.env.WEBSITE_API_SECRET;
      else process.env.WEBSITE_API_SECRET = previousSecret;
    }
  });

  test("validates a script through Samy's compiler", async () => {
    process.env.WEBSITE_API_SECRET = secret;
    const response = await createWebsiteApi(
      {} as Client,
      "http://localhost",
    ).request(
      new Request("http://localhost/internal/v1/messages/preview", {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}` },
        body: JSON.stringify({
          script: "{embed}$v{title: Hello}$v{description: World}",
        }),
      }),
    );
    expect(response.status).toBe(200);
    const result = (await response.json()) as { data: { kind: string } };
    expect(result.data.kind).toBe("embed");
  });

  test("compiles section thumbnail options and preserves URL-only scripts", () => {
    const base =
      "{cv2}$v{container}$v{section}$v{text: First}$v{text: Second}$v{text: Third}";
    const url = "https://example.com/image.png";
    const cases = [
      { args: url, accessory: { type: 11, media: { url } } },
      {
        args: `${url} && Image description && spoiler`,
        accessory: {
          type: 11,
          media: { url },
          description: "Image description",
          spoiler: true,
        },
      },
      {
        args: `${url} && && spoiler`,
        accessory: { type: 11, media: { url }, spoiler: true },
      },
    ];
    for (const { args, accessory } of cases) {
      const compiled = buildScriptMessage(`${base}$v{thumbnail: ${args}}`);
      expect(compiled).toMatchObject({
        success: true,
        message: {
          body: {
            components: [
              {
                components: [
                  {
                    type: 9,
                    components: [
                      { content: "First" },
                      { content: "Second" },
                      { content: "Third" },
                    ],
                    accessory,
                  },
                ],
              },
            ],
          },
        },
      });
    }
    expect(
      buildScriptMessage(`${base}$v{thumbnail: ${url} && ${"x".repeat(1025)}}`)
        .success,
    ).toBe(false);
  });

  test("requires Manage Server for guild reads", async () => {
    const client = {
      guilds: {
        cache: {
          get: () => ({
            members: {
              fetch: async () => ({ permissions: { has: () => false } }),
            },
          }),
        },
      },
    } as unknown as Client;
    const response = await executeGuildAction(client, {
      guildId,
      userId,
      method: "GET",
      resource: "guild",
      body: {},
    });
    expect(response?.status).toBe(403);
  });

  test("requires Administrator for moderation settings", async () => {
    const client = {
      guilds: {
        cache: {
          get: () => ({
            members: {
              fetch: async () => ({
                permissions: { has: (permission: bigint) => permission !== 8n },
              }),
            },
          }),
        },
      },
    } as unknown as Client;
    const response = await executeGuildAction(client, {
      guildId,
      userId,
      method: "PUT",
      resource: "settings",
      body: { section: "moderation", key: "jail" },
    });
    expect(response?.status).toBe(403);
  });

  test("requires Administrator for dashboard lockdown actions", async () => {
    const guild = {
      members: {
        fetch: async () => ({
          permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
        }),
      },
    };
    const client = {
      guilds: { cache: new Map([[guildId, guild]]) },
    } as unknown as Client;
    const response = await executeGuildAction(client, {
      guildId,
      userId,
      method: "POST",
      resource: "lockdown",
      body: { active: true },
    });
    expect(response?.status).toBe(403);
    expect(response?.error?.message).toBe(
      "Administrator permission is required to change server lockdown",
    );
  });

  test("requires Administrator to send a verification panel", async () => {
    const guild = {
      members: {
        fetch: async () => ({
          permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
        }),
      },
    };
    const client = {
      guilds: { cache: new Map([[guildId, guild]]) },
    } as unknown as Client;
    const response = await executeGuildAction(client, {
      guildId,
      userId,
      method: "POST",
      resource: "verification-panel",
      body: {},
    });

    expect(response?.status).toBe(403);
    expect(response?.error?.message).toBe(
      "Administrator permission is required to send a verification panel",
    );
  });

  test("rejects invalid timezone updates", async () => {
    process.env.WEBSITE_API_SECRET = secret;
    const response = await createWebsiteApi(
      {} as Client,
      "http://localhost",
    ).request(
      new Request("http://localhost/internal/v1/users/settings", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-Samy-User-Id": userId,
        },
        body: JSON.stringify({ timezone: "Not/A_Timezone" }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { message: "Choose a valid timezone" },
    });
  });

  test("rechecks permissions for moderation record reads", async () => {
    process.env.WEBSITE_API_SECRET = secret;
    let permissions = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
    const guild = {
      id: guildId,
      members: {
        fetch: async ({ force }: { force: boolean }) => {
          expect(force).toBe(true);
          return { permissions };
        },
      },
    };
    const client = {
      guilds: { cache: new Map([[guildId, guild]]) },
    } as unknown as Client;
    const app = createWebsiteApi(client, "http://localhost");
    const request = (resource: string, query = "before=invalid") =>
      app.request(
        `http://localhost/internal/v1/guilds/${guildId}/${resource}?${query}`,
        {
          headers: {
            Authorization: `Bearer ${secret}`,
            "X-Samy-User-Id": userId,
          },
        },
      );

    expect(
      (
        await app.request(
          `http://localhost/internal/v1/guilds/${guildId}/cases?before=invalid`,
        )
      ).status,
    ).toBe(401);
    const manager = await request("cases");
    expect(manager.status).toBe(403);
    expect(manager.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await manager.json()).toEqual({
      error: {
        message:
          "Timeout Members permission is required to review moderation records",
      },
    });
    for (const resource of ["warnings", "notes"]) {
      const denied = await request(resource);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({
        error: {
          message:
            "Timeout Members permission is required to review moderation records",
        },
      });
    }
    permissions = new PermissionsBitField(PermissionFlagsBits.ModerateMembers);
    expect((await request("cases")).status).toBe(403);
    permissions = new PermissionsBitField(PermissionFlagsBits.Administrator);
    expect((await request("cases")).status).toBe(400);
    const invalidPage = await request("warnings", "page=invalid");
    expect(invalidPage.status).toBe(400);
    expect(await invalidPage.json()).toEqual({
      error: { message: "Invalid records page" },
    });
  });
});

describe("dashboard setup API", () => {
  test("requires Manage Channels to create server log channels", async () => {
    const guild = {
      id: guildId,
      members: {
        fetch: async () => ({
          permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
        }),
      },
    };
    const client = {
      guilds: { cache: new Map([[guildId, guild]]) },
    } as unknown as Client;
    const result = await executeGuildAction(client, {
      guildId,
      userId,
      method: "POST",
      resource: "logs",
      body: { action: "setup", reason: "test" },
    });

    expect(result?.status).toBe(403);
    expect(result?.error?.message).toBe(
      "Manage Channels permission is required to create log channels",
    );
  });

  test("preserves confirmed installations when a shard cannot answer", async () => {
    process.env.WEBSITE_API_SECRET = secret;
    const remoteGuildId = "345678901234567890";
    const missingGuildId = "456789012345678901";
    let shardUnavailable = true;
    const client = {
      isReady: () => true,
      ws: { shards: new Map([[0, { status: 0 }]]) },
      guilds: { cache: new Map([[guildId, {}]]) },
      shard: {
        ids: [0],
        count: 3,
        broadcastEval: async (_fn: unknown, options: { shard: number }) => {
          if (options.shard === 2 && shardUnavailable)
            throw new Error("Offline");
          return {
            complete: true,
            installed: options.shard === 1 ? [remoteGuildId] : [],
          };
        },
      },
    } as unknown as Client;
    const app = createWebsiteApi(client, "http://localhost");
    const lookup = () =>
      app.request("http://localhost/internal/v1/guilds/installations", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-Samy-User-Id": userId,
        },
        body: JSON.stringify({
          guildIds: [guildId, remoteGuildId, missingGuildId],
        }),
      });

    const partial = await lookup();
    expect(partial.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await partial.json()).toEqual({
      data: {
        [guildId]: {
          installation: "installed",
          banner: null,
          memberCount: 0,
        },
        [remoteGuildId]: {
          installation: "installed",
          banner: null,
          memberCount: null,
        },
        [missingGuildId]: {
          installation: "unknown",
          banner: null,
          memberCount: null,
        },
      },
    });
    shardUnavailable = false;
    expect(await (await lookup()).json()).toEqual({
      data: {
        [guildId]: {
          installation: "installed",
          banner: null,
          memberCount: 0,
        },
        [remoteGuildId]: {
          installation: "installed",
          banner: null,
          memberCount: null,
        },
        [missingGuildId]: {
          installation: "uninstalled",
          banner: null,
          memberCount: null,
        },
      },
    });
  });

  test("uses sample member variables in the guild preview and rechecks access", async () => {
    let canManage = true;
    let permissionChecks = 0;
    const guild = {
      id: guildId,
      name: "Lantern Club",
      roles: { cache: { map: () => [] } },
      members: {
        fetch: async ({ force }: { force: boolean }) => {
          expect(force).toBe(true);
          permissionChecks += 1;
          return { permissions: { has: () => canManage } };
        },
      },
    };
    const client = {
      guilds: { cache: new Map([[guildId, guild]]) },
    } as unknown as Client;
    const action = {
      guildId,
      userId,
      method: "POST",
      resource: "preview",
      body: {
        script:
          "{cv2}$v{container}$v{text: Welcome {user.displayname} to {guild.name}}",
      },
    };
    const response = await executeGuildAction(client, action);
    expect(response?.status).toBe(200);
    expect(JSON.stringify(response?.data)).toContain(
      "Welcome Mika to Lantern Club",
    );
    canManage = false;
    expect((await executeGuildAction(client, action))?.status).toBe(403);
    expect(permissionChecks).toBe(2);
  });
});

describe("message builder publishing", () => {
  test("shares a cooldown across channels and publishers in the same server", async () => {
    process.env.WEBSITE_API_SECRET = secret;
    const otherGuildId = "345678901234567890";
    const otherUserId = "456789012345678901";
    const channelId = "567890123456789012";
    const otherChannelId = "678901234567890123";
    const permissions = new PermissionsBitField(
      PermissionFlagsBits.ManageGuild,
    );
    const botPermissions = new PermissionsBitField(
      PermissionFlagsBits.Administrator,
    );
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let sends = 0;
    const makeGuild = (id: string) => ({
      id,
      members: {
        fetch: async () => ({ permissions }),
        fetchMe: async () => ({ permissionsIn: () => botPermissions }),
      },
      channels: {
        fetch: async () => ({
          type: ChannelType.GuildText,
          send: async () => {
            if (++sends === 1) {
              started.resolve();
              await finish.promise;
            }
            return { id: "789012345678901234" };
          },
        }),
      },
    });
    const client = {
      cooldowns: new Map<string, number>(),
      useCooldown: Client.prototype.useCooldown,
      guilds: {
        cache: new Map([
          [guildId, makeGuild(guildId)],
          [otherGuildId, makeGuild(otherGuildId)],
        ]),
      },
    } as unknown as Client;
    const app = createWebsiteApi(client, "http://localhost");
    const publish = (guild = guildId, user = userId, channel = channelId) =>
      app.request(`http://localhost/internal/v1/guilds/${guild}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
          "X-Samy-User-Id": user,
        },
        body: JSON.stringify({ script: "Hello", channelId: channel }),
      });
    const initial = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(initial);

    try {
      expect((await publish(guildId, userId, "invalid")).status).toBe(400);
      const first = publish();
      await started.promise;
      const limited = await publish(guildId, otherUserId, otherChannelId);
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("5");
      expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
      expect(sends).toBe(1);

      expect((await publish(otherGuildId)).status).toBe(200);
      finish.resolve();
      const successful = await first;
      expect(successful.status).toBe(200);
      expect(await successful.json()).toMatchObject({
        data: { retryAfterSeconds: 5 },
      });

      clock.mockReturnValue(initial + 2_000);
      const retry = await publish();
      expect(retry.status).toBe(429);
      expect(retry.headers.get("Retry-After")).toBe("3");
      clock.mockReturnValue(initial + 5_000);
      expect((await publish()).status).toBe(200);
      expect(sends).toBe(3);
    } finally {
      finish.resolve();
      clock.mockRestore();
    }
  });
});
