import { describe, expect, mock, spyOn, test } from "bun:test";
import type Client from "@/classes/Client";
import type { ChatInputCommandInteraction } from "discord.js";
import type { Interaction } from "@/classes/Interaction";
import { createPrivateRoutes } from "@/api/routes/private";
import prisma from "@/libs/Prisma";
import { commandAccess } from "@/modules/settings";
import { fmCommand, scrobbleCommand } from "./discord";
import { defaultLastPlayedTemplate, defaultPlayingTemplate } from "./template";
import { loadConnection } from "./settings";

const database = process.env.SAMY_MUSIC_TEST_DATABASE_URL;
const websiteSecret = "test-website-secret-at-least-24-characters";
const user = "234567891012345678";
const other = "234567891012345679";

test("music commands allow user installs and bypass Samy's guild settings", async () => {
  for (const command of [fmCommand, scrobbleCommand]) {
    expect(command.data.integration_types).toEqual([0, 1]);
    expect(command.data.contexts).toEqual([0, 1, 2]);
    expect(
      await commandAccess(
        { guildId: "1", channelId: null },
        command.name,
        command.category,
      ),
    ).toEqual({ error: null });
  }
});

describe.skipIf(!database || database !== process.env.DATABASE_URL)(
  "music account settings database",
  () => {
    test("keeps one connection, validates switches, isolates accounts, and preserves embeds", async () => {
      const previous = {
        WEBSITE_API_SECRET: process.env.WEBSITE_API_SECRET,
        MUSIC_RELAY_URL: process.env.MUSIC_RELAY_URL,
        MUSIC_RELAY_SECRET: process.env.MUSIC_RELAY_SECRET,
        MUSIC_ENCRYPTION_KEY: process.env.MUSIC_ENCRYPTION_KEY,
      };
      process.env.WEBSITE_API_SECRET = websiteSecret;
      process.env.MUSIC_RELAY_URL = "https://relay.example.com";
      process.env.MUSIC_RELAY_SECRET =
        "test-music-relay-secret-at-least-32-characters";
      process.env.MUSIC_ENCRYPTION_KEY = "23".repeat(32);
      const api = createPrivateRoutes({} as Client);
      const last = { name: "Played song", date: { uts: "100" } };
      const active = { name: "Current song", "@attr": { nowplaying: "true" } };
      const upstream = spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          Response.json({ recenttracks: { track: [last] } }),
        )
        .mockResolvedValueOnce(Response.json({ error: 10 }))
        .mockResolvedValueOnce(
          Response.json({ recenttracks: { track: [active] } }),
        )
        .mockResolvedValueOnce(
          Response.json({ recenttracks: { track: [active, last] } }),
        )
        .mockResolvedValueOnce(
          Response.json({ recenttracks: { track: [active, last] } }),
        )
        .mockResolvedValueOnce(Response.json({ user: { playcount: "150" } }))
        .mockResolvedValueOnce(
          Response.json({ recenttracks: { track: [active, last] } }),
        )
        .mockResolvedValueOnce(
          Response.json({
            payload: {
              user_name: "lb-tester",
              listens: [
                {
                  listened_at: 100,
                  track_metadata: { track_name: "Played song" },
                },
              ],
            },
          }),
        );
      const call = (
        id: string,
        method: string,
        tail = "",
        body: unknown = {},
        authenticated = true,
      ) =>
        api.request(`/users/music${tail}`, {
          method,
          headers: {
            "X-Samy-User-Id": id,
            ...(authenticated
              ? { Authorization: `Bearer ${websiteSecret}` }
              : {}),
          },
          body: method === "GET" ? undefined : JSON.stringify(body),
        });
      try {
        expect((await call(user, "GET", "", {}, false)).status).toBe(401);
        const linked = await call(user, "PUT", "/connection", {
          provider: "lastfm",
          account: "tester",
          key: "my-api-key",
        });
        expect(linked.status).toBe(200);
        expect(await linked.json()).toMatchObject({
          data: { provider: "lastfm", hasKey: true, share: false },
        });
        const stored = await prisma.musicProfile.findUniqueOrThrow({
          where: { userId: user },
        });
        expect(stored.credential).not.toContain("my-api-key");
        expect(loadConnection(stored).key).toBe("my-api-key");
        expect(
          (
            await call(user, "PUT", "/connection", {
              provider: "lastfm",
              account: "new",
              key: "bad",
            })
          ).status,
        ).toBe(403);
        const empty = await call(user, "PUT", "/connection", {
          provider: "lastfm",
          account: "new",
          key: "valid",
        });
        expect(empty.status).toBe(400);
        expect(await empty.json()).toMatchObject({
          error: { message: expect.stringContaining("no completed listens") },
        });
        const saved = await call(user, "PATCH", "/preferences", {
          share: true,
          template: defaultPlayingTemplate,
        });
        expect(await saved.json()).toMatchObject({
          data: { account: "tester", share: true },
        });
        expect(await (await call(other, "GET")).json()).toMatchObject({
          data: { provider: null, hasKey: false },
        });
        expect(
          (
            await call(other, "PATCH", "/preferences", {
              userId: user,
              share: false,
            })
          ).status,
        ).toBe(400);
        expect(await (await call(user, "GET")).json()).toMatchObject({
          data: {
            share: true,
            defaultTemplates: {
              playing: defaultPlayingTemplate,
              lastPlayed: defaultLastPlayedTemplate,
            },
          },
        });
        const layout = await call(user, "POST", "/preview", {
          script: defaultPlayingTemplate,
          layoutOnly: true,
        });
        expect(layout.status).toBe(200);
        expect(await layout.json()).toMatchObject({
          data: {
            kind: "cv2",
            body: {
              components: [
                {
                  components: [
                    {
                      accessory: { media: { url: "{artwork}" } },
                    },
                    { content: expect.stringContaining("{listener.plays}") },
                  ],
                },
              ],
            },
          },
        });

        const reply = mock((_data: object) => {});
        const interaction = {
          user: { id: user },
          getOptionValue: (name: string) =>
            name === "user" ? other : undefined,
          defer: async () => {},
          reply,
        } as unknown as Interaction<ChatInputCommandInteraction>;
        await fmCommand.execute?.(
          {
            logger: { info: mock(() => {}), warn: mock(() => {}) },
          } as unknown as Client,
          interaction,
        );
        expect(reply).toHaveBeenCalledWith(
          expect.objectContaining({
            components: [
              expect.objectContaining({
                components: [
                  expect.objectContaining({
                    content: "This user hasn’t shared a music profile.",
                  }),
                ],
              }),
            ],
          }),
        );
        expect(upstream).toHaveBeenCalledTimes(3);
        expect(
          await (await call(user, "GET", "/playback")).json(),
        ).toMatchObject({
          data: {
            playing: { title: "Current song" },
            lastPlayed: { title: "Played song" },
          },
        });
        expect(upstream).toHaveBeenCalledTimes(5);
        const previewInput = {
          provider: "lastfm",
          account: "tester",
          playing: true,
          track: { title: "Current song", playing: true },
        };
        expect(
          await (
            await call(user, "POST", "/preview", {
              ...previewInput,
              script: "{track}",
            })
          ).json(),
        ).toMatchObject({ data: { body: { content: "Current song" } } });
        expect(upstream).toHaveBeenCalledTimes(5);
        expect(
          await (
            await call(user, "POST", "/preview", {
              ...previewInput,
              script: "{track} · {listener.plays}",
            })
          ).json(),
        ).toMatchObject({ data: { body: { content: "Current song · 150" } } });
        expect(upstream).toHaveBeenCalledTimes(6);
        const newTemplates = await call(user, "PATCH", "/preferences", {
          playingTemplate: "Right now {track}",
          lastPlayedTemplate: "Last played · {time.full}\n{track}",
        });
        expect(await newTemplates.json()).toMatchObject({
          data: {
            playingTemplate: "Right now {track}",
            lastPlayedTemplate: "Last played · {time.full}\n{track}",
          },
        });

        const rotated = await call(user, "PUT", "/connection", {
          provider: "lastfm",
          account: "tester",
          key: "rotated",
        });
        expect(await rotated.json()).toMatchObject({
          data: { account: "tester", share: true },
        });
        const switched = await call(user, "PUT", "/connection", {
          provider: "listenbrainz",
          account: "lb-tester",
        });
        expect(await switched.json()).toMatchObject({
          data: { account: "lb-tester", share: false, hasKey: false },
        });
        const unlinked = await call(user, "DELETE", "/connection");
        expect(await unlinked.json()).toMatchObject({
          data: {
            provider: null,
            hasKey: false,
            share: false,
            template: defaultPlayingTemplate,
          },
        });
      } finally {
        upstream.mockRestore();
        for (const [name, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await prisma.musicProfile.deleteMany({
          where: { userId: { in: [user, other] } },
        });
      }
    });
  },
);
