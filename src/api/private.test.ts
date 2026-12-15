import { describe, expect, spyOn, test } from "bun:test";
import {
  ChannelType,
  PermissionsBitField,
  PermissionFlagsBits,
} from "discord.js";
import Client from "@/classes/Client";
import { buildScriptMessage } from "@/libs/scripting";
import { createWebsiteApi } from "./server";
import { executeGuildAction } from "./services/guild-action";

const secret = "test-private-api-secret-at-least-24-characters";
const guildId = "123456789012345678";
const userId = "234567890123456789";

describe("private website API", () => {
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

  test("rechecks both Discord permissions for case reads", async () => {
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
    const url = `http://localhost/internal/v1/guilds/${guildId}/cases?before=invalid`;
    expect((await app.request(url)).status).toBe(401);
    const request = () =>
      app.request(url, {
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-Samy-User-Id": userId,
        },
      });

    const manager = await request();
    expect(manager.status).toBe(403);
    expect(manager.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await manager.json()).toEqual({
      error: {
        message: "Timeout Members permission is required to review cases",
      },
    });
    permissions = new PermissionsBitField(PermissionFlagsBits.ModerateMembers);
    expect((await request()).status).toBe(403);
    permissions = new PermissionsBitField(PermissionFlagsBits.Administrator);
    expect((await request()).status).toBe(400);
  });
});

describe("dashboard setup API", () => {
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
        [guildId]: "installed",
        [remoteGuildId]: "installed",
        [missingGuildId]: "unknown",
      },
    });
    shardUnavailable = false;
    expect(await (await lookup()).json()).toEqual({
      data: {
        [guildId]: "installed",
        [remoteGuildId]: "installed",
        [missingGuildId]: "uninstalled",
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
