import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { Guild, User } from "discord.js";
import type Client from "@/classes/Client";
import type { CommandExecute } from "@/classes/Command";
import guildDelete from "@/events/guildDeleteCleanup";
import userProfileUpdate from "@/events/userProfileUpdate";
import birthdayCommand from "@/interaction/commands/utility/birthday";
import timezoneCommand from "@/interaction/commands/utility/timezone";
import { analytics, recordGuildEvent } from "@/libs/Analytics";
import prisma from "@/libs/Prisma";
import { loadFamilyGraph } from "@/utils/family";
import { createWebsiteApi } from "./server";
import { guildAnalyticsSummary } from "./services/guild-logs-analytics";
import { recordWebsiteSignIn } from "./services/website-profile";

const databaseUrl = process.env.SAMY_PROFILE_TEST_DATABASE_URL;
const secret = "profile-test-private-api-secret";
const owner = "100000000000001101";
const relative = "100000000000001102";
const spouse = "100000000000001103";
const newUser = "100000000000001104";
const neverSignedIn = "100000000000001105";
const viewer = "100000000000001106";
const guildId = "100000000000001108";
const removedGuildId = "100000000000001109";
const largeFamily = Array.from({ length: 101 }, (_, i) =>
  String(100000000000002000n + BigInt(i)),
);
const userIds = [
  owner,
  relative,
  spouse,
  newUser,
  neverSignedIn,
  viewer,
  ...largeFamily,
];
const guildIds = [guildId, removedGuildId];
const logger = { error() {}, warn() {}, debug() {} };
const client = { logger } as unknown as Client;
const app = createWebsiteApi(client, "http://localhost");

function request(
  path: string,
  viewerId?: string,
  method = "GET",
  body?: object,
) {
  return app.request(`http://localhost/internal/v1/users/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      ...(viewerId ? { "X-Samy-User-Id": viewerId } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const session = (userId: string, username: string) =>
  request("profile/session", userId, "POST", { username, avatar: null });
const profile = (userId: string, viewerId?: string) =>
  request(`profile/${userId}`, viewerId);
const family = (userId: string, viewerId?: string) =>
  request(`profile/${userId}/family`, viewerId);
const settings = (userId: string, body?: object) =>
  request("settings", userId, body ? "PUT" : "GET", body);

function identity(id: string, name: string) {
  return {
    id,
    username: name.toLowerCase().replaceAll(" ", "-"),
    displayName: name,
    avatar: "abc",
    banner: "def",
    accentColor: 0,
  };
}

async function clean() {
  await prisma.guildEvent.deleteMany({ where: { guildId: { in: guildIds } } });
  await prisma.guildLogEvent.deleteMany({
    where: { guildId: { in: guildIds } },
  });
  await prisma.guildInviteJoin.deleteMany({
    where: { guildId: { in: guildIds } },
  });
  await prisma.guildConfig.deleteMany({ where: { guildId: { in: guildIds } } });
  await prisma.marriage.deleteMany({
    where: { members: { some: { userId: { in: userIds } } } },
  });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}

describe.skipIf(!databaseUrl || process.env.DATABASE_URL !== databaseUrl)(
  "website profiles with isolated PostgreSQL",
  () => {
    const previousSecret = process.env.WEBSITE_API_SECRET;
    beforeAll(() => {
      process.env.WEBSITE_API_SECRET = secret;
    });
    beforeEach(clean);

    afterAll(async () => {
      try {
        await clean();
      } finally {
        if (previousSecret === undefined) delete process.env.WEBSITE_API_SECRET;
        else process.env.WEBSITE_API_SECRET = previousSecret;
      }
    });

    test("website sign-in makes a profile public immediately", async () => {
      await prisma.user.create({
        data: { id: neverSignedIn, username: "bot-only" },
      });
      const missing = await profile(neverSignedIn);
      expect(missing.status).toBe(404);
      expect(missing.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await (await profile(viewer)).json()).toEqual(
        await missing.json(),
      );

      await recordWebsiteSignIn(identity(newUser, "First visit"));
      const publicProfile = await profile(newUser);
      expect(publicProfile.status).toBe(200);
      expect(publicProfile.headers.get("Cache-Control")).toBe(
        "private, no-store",
      );
      expect(await publicProfile.json()).toMatchObject({
        data: {
          displayName: "First visit",
          username: "first-visit",
          avatar: "abc",
          banner: "def",
        },
      });
      expect(
        (
          await app.request(
            `http://localhost/internal/v1/users/profile/${newUser}`,
          )
        ).status,
      ).toBe(401);

      await recordWebsiteSignIn(identity(newUser, "Return visit"));
      expect(await (await profile(newUser)).json()).toMatchObject({
        data: {
          displayName: "Return visit",
          activity: {
            messages: 0,
            inviteJoins: 0,
            voiceSeconds: 0,
            commands: 0,
          },
        },
      });

      expect(await (await session(spouse, "existing-session")).json()).toEqual({
        data: { userId: spouse },
      });
      expect(await (await session(spouse, "existing-session")).json()).toEqual({
        data: { userId: spouse },
      });
      expect(await (await profile(spouse)).json()).toMatchObject({
        data: { username: "existing-session", banner: null },
      });
    });

    test("saved events include older activity, paused servers, and servers Samy has left", async () => {
      await prisma.guildConfig.createMany({
        data: [
          { guildId, analyticsEnabled: true },
          { guildId: removedGuildId, analyticsEnabled: true },
        ],
      });
      const old = new Date(Date.now() - 1300 * 86_400_000);
      await prisma.guildEvent.createMany({
        data: [
          {
            guildId,
            type: "message_create",
            actorId: owner,
            createdAt: old,
            metadata: { count: 4 },
          },
          { guildId, type: "message_create", actorId: owner },
          { guildId: removedGuildId, type: "message_create", actorId: owner },
          { guildId, type: "invite_create", actorId: owner },
          { guildId, type: "invite_use", actorId: owner, targetId: relative },
          {
            guildId,
            type: "member_join",
            targetId: relative,
            metadata: { inviterId: owner },
          },
          { guildId, type: "member_join", targetId: owner },
          { guildId, type: "member_join", targetId: owner },
          { guildId: removedGuildId, type: "member_join", targetId: owner },
          {
            guildId: removedGuildId,
            type: "voice_leave",
            actorId: owner,
            metadata: { durationSeconds: 3600 },
          },
          { guildId: removedGuildId, type: "command_used", actorId: owner },
        ],
      });
      await prisma.guildConfig.update({
        where: { guildId },
        data: { analyticsEnabled: false },
      });
      await recordGuildEvent({
        guildId,
        type: "message_create",
        actorId: owner,
        metadata: { count: 100 },
      });
      await analytics.flush();
      await prisma.guildLogEvent.create({
        data: {
          guildId: removedGuildId,
          category: "messages",
          title: "Deleted message",
        },
      });
      await prisma.guildInviteJoin.create({
        data: { guildId: removedGuildId, joinerId: owner },
      });
      const removedGuild = { id: removedGuildId } as Guild;
      await guildDelete.execute(client, removedGuild);
      expect(
        await prisma.guildLogEvent.count({
          where: { guildId: removedGuildId },
        }),
      ).toBe(0);
      expect(
        await prisma.guildInviteJoin.count({
          where: { guildId: removedGuildId },
        }),
      ).toBe(0);

      const guild = {
        id: guildId,
        channels: { cache: new Map() },
        members: { cache: new Map() },
      } as unknown as Guild;
      const all = await guildAnalyticsSummary(guild, { range: "all" });
      expect(all.data).toMatchObject({
        enabled: false,
        firstRecordedDate: old.toISOString().slice(0, 10),
        days: 1095,
        totals: { messages: 5, messageAuthors: 1, inviteJoins: 1 },
      });
      expect((all.data as { activity: unknown[] }).activity.length).toBe(1095);
      const recent = await guildAnalyticsSummary(guild, { range: "7d" });
      expect(recent.data).toMatchObject({
        enabled: false,
        days: 7,
        totals: { messages: 1 },
      });

      await recordWebsiteSignIn(identity(owner, "Profile Owner"));
      expect(await (await profile(owner)).json()).toHaveProperty(
        "data.activity",
        {
          messages: 6,
          inviteJoins: 1,
          voiceSeconds: 3600,
          commands: 1,
        },
      );
    });

    test("filters activity and birthday preferences while keeping family summaries public", async () => {
      await recordWebsiteSignIn(identity(owner, "Profile Owner"));
      await prisma.user.create({
        data: { id: neverSignedIn, username: "discord-relative" },
      });
      await recordWebsiteSignIn(identity(relative, "Shared Relative"));
      await prisma.adoption.createMany({
        data: [
          { parentId: owner, childId: relative },
          { parentId: owner, childId: neverSignedIn },
        ],
      });
      expect(
        (await settings(owner, { birthday: { month: 2, day: 29 } })).status,
      ).toBe(200);

      const initial = await (await profile(owner)).json();
      expect(initial).not.toHaveProperty("data.birthday");
      expect(initial).toMatchObject({
        data: {
          family: {
            children: {
              count: 2,
              names: ["discord-relative", "Shared Relative"],
            },
          },
        },
      });
      const preferences = await (await settings(owner)).json();
      expect(preferences).toMatchObject({
        data: {
          profile: {
            shareMessages: true,
            shareInviteJoins: true,
            shareVoice: true,
            shareCommands: true,
            shareBirthday: false,
          },
        },
      });
      expect(preferences).not.toHaveProperty("data.profile.shareFamily");
      expect(preferences).not.toHaveProperty("data.profile.shareInvites");
      expect(preferences).not.toHaveProperty("data.profile.shareServerJoins");

      const activityFields = {
        shareMessages: "messages",
        shareInviteJoins: "inviteJoins",
        shareVoice: "voiceSeconds",
        shareCommands: "commands",
      } as const;
      for (const [preference, field] of Object.entries(activityFields)) {
        expect(
          (await settings(owner, { profile: { [preference]: false } })).status,
        ).toBe(200);
        const response = await (await profile(owner, viewer)).json();
        expect(response).not.toHaveProperty(`data.activity.${field}`);
        expect(await (await profile(owner, owner)).json()).toMatchObject({
          data: { activity: { [field]: expect.any(Number) } },
        });
      }

      await settings(owner, {
        profile: { shareBirthday: true },
      });
      const shared = await (await profile(owner)).json();
      expect(shared).toEqual({
        data: {
          id: owner,
          username: "profile-owner",
          displayName: "Profile Owner",
          avatar: "abc",
          banner: "def",
          accentColor: 0,
          birthday: { month: 2, day: 29 },
          family: {
            spouses: { count: 0, names: [] },
            parents: { count: 0, names: [] },
            children: {
              count: 2,
              names: ["discord-relative", "Shared Relative"],
            },
          },
        },
      });
      expect(await (await profile(owner, owner)).json()).toMatchObject({
        data: {
          family: {
            children: {
              count: 2,
              names: ["discord-relative", "Shared Relative"],
            },
          },
        },
      });

      expect(
        (await settings(relative, { profile: { shareFamily: false } })).status,
      ).toBe(400);
      expect(
        (await settings(owner, { profile: { isPublic: false } })).status,
      ).toBe(400);
      const stillPublic = await profile(owner);
      expect(stillPublic.status).toBe(200);
      expect(await stillPublic.json()).toMatchObject({
        data: {
          birthday: { month: 2, day: 29 },
          family: {
            children: {
              count: 2,
              names: ["discord-relative", "Shared Relative"],
            },
          },
        },
      });
      expect(await (await profile(owner)).json()).not.toHaveProperty(
        "data.activity",
      );
    });

    test("returns the same unavailable response for unknown and bot-only profiles", async () => {
      await prisma.user.create({
        data: { id: neverSignedIn, username: "discord-relative" },
      });
      const missing = await family(viewer);
      const botOnly = await family(neverSignedIn);
      expect(missing.status).toBe(404);
      expect(botOnly.status).toBe(404);
      expect(botOnly.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await botOnly.json()).toEqual(await missing.json());

      await recordWebsiteSignIn(identity(newUser, "First visit"));
      const empty = await family(newUser);
      expect(empty.status).toBe(200);
      expect(empty.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await empty.json()).toEqual({
        data: {
          rootId: newUser,
          members: [
            {
              id: newUser,
              username: "first-visit",
              displayName: "First visit",
              avatar: "abc",
              generation: 0,
              hasProfile: true,
            },
          ],
          edges: [],
          limitReached: false,
        },
      });
    });

    test("shares the saved account timezone only when enabled", async () => {
      await recordWebsiteSignIn(identity(owner, "Profile Owner"));
      const ownerProfile = async () => (await profile(owner, owner)).json();
      const visitorProfile = async () => (await profile(owner, viewer)).json();

      expect(await (await settings(owner)).json()).toMatchObject({
        data: { timezone: null, profile: { shareTimezone: false } },
      });
      expect(await ownerProfile()).not.toHaveProperty("data.timezone");
      expect(await visitorProfile()).not.toHaveProperty("data.timezone");

      const interaction = {
        user: { id: owner, username: "profile-owner", avatar: null },
        defer: async () => {},
        reply: async () => {},
        getOptionValue: () => "America/New_York",
      } as unknown as Parameters<CommandExecute>[1];
      await timezoneCommand.subcommands
        .get("set")!
        .execute(client, interaction);
      expect(await ownerProfile()).toHaveProperty(
        "data.timezone",
        "America/New_York",
      );
      expect(await visitorProfile()).not.toHaveProperty("data.timezone");
      expect(await (await profile(owner)).json()).not.toHaveProperty(
        "data.timezone",
      );

      expect(
        (await settings(owner, { profile: { shareTimezone: "true" } })).status,
      ).toBe(400);
      expect(
        await (
          await settings(owner, { profile: { shareTimezone: true } })
        ).json(),
      ).toHaveProperty("data.profile.shareTimezone", true);
      expect(await (await profile(owner)).json()).toHaveProperty(
        "data.timezone",
        "America/New_York",
      );

      expect((await settings(owner, { timezone: "Asia/Tokyo" })).status).toBe(
        200,
      );
      expect(await visitorProfile()).toHaveProperty(
        "data.timezone",
        "Asia/Tokyo",
      );
      expect((await settings(owner, { timezone: null })).status).toBe(200);
      expect(await ownerProfile()).not.toHaveProperty("data.timezone");
      expect(await visitorProfile()).not.toHaveProperty("data.timezone");

      expect(
        (
          await settings(owner, {
            timezone: "Europe/Paris",
            profile: { shareTimezone: false },
          })
        ).status,
      ).toBe(200);
      expect(await ownerProfile()).toHaveProperty(
        "data.timezone",
        "Europe/Paris",
      );
      expect(await visitorProfile()).not.toHaveProperty("data.timezone");
    });

    test("includes extended relatives and links profiles as soon as they sign in", async () => {
      await recordWebsiteSignIn(identity(owner, "Profile Owner"));
      await recordWebsiteSignIn(identity(spouse, "Profile Spouse"));
      await recordWebsiteSignIn(identity(relative, "Grandchild"));
      await prisma.websiteProfile.update({
        where: { userId: spouse },
        data: { shareFamily: false },
      });
      await prisma.user.create({
        data: {
          id: neverSignedIn,
          username: "discord-relative",
          avatar: "aaab",
        },
      });
      await prisma.marriage.create({
        data: { members: { create: [{ userId: owner }, { userId: spouse }] } },
      });
      await prisma.adoption.createMany({
        data: [
          { parentId: spouse, childId: neverSignedIn },
          { parentId: neverSignedIn, childId: relative },
        ],
      });

      const signedOut = await family(owner);
      expect(signedOut.status).toBe(200);
      expect(signedOut.headers.get("Cache-Control")).toBe("private, no-store");
      const tree = await signedOut.json();
      expect(tree).toMatchObject({
        data: {
          rootId: owner,
          members: [
            { id: owner, generation: 0, hasProfile: true },
            { id: spouse, generation: 0, hasProfile: true },
            {
              id: neverSignedIn,
              displayName: "discord-relative",
              avatar: "aaab",
              generation: 1,
              hasProfile: false,
            },
            { id: relative, generation: 2, hasProfile: true },
          ],
          edges: [
            { from: owner, to: spouse, type: "marriage" },
            { from: spouse, to: neverSignedIn, type: "adoption" },
            { from: neverSignedIn, to: relative, type: "adoption" },
          ],
          limitReached: false,
        },
      });
      expect(await (await family(owner, owner)).json()).toEqual(tree);

      const before = {
        id: neverSignedIn,
        username: "discord-relative",
        avatar: "aaab",
      };
      const after = { ...before, avatar: "aaac" };
      await userProfileUpdate.execute(client, before as User, after as User);
      expect(await (await family(owner)).json()).toMatchObject({
        data: {
          members: expect.arrayContaining([
            expect.objectContaining({
              id: neverSignedIn,
              avatar: "aaac",
              hasProfile: false,
            }),
          ]),
        },
      });

      await recordWebsiteSignIn(identity(neverSignedIn, "New Profile"));
      const updated = await (await family(owner)).json();
      expect(updated).toMatchObject({
        data: {
          members: expect.arrayContaining([
            {
              id: neverSignedIn,
              displayName: "New Profile",
              hasProfile: true,
              username: "new-profile",
              avatar: "abc",
              generation: 1,
            },
          ]),
        },
      });

      await prisma.adoption.create({
        data: { parentId: relative, childId: owner },
      });
      const cyclic = await (await family(owner)).json();
      expect(cyclic).toHaveProperty("data.members.length", 4);
      expect(cyclic).toHaveProperty("data.edges.length", 4);
      expect(await (await family(owner)).json()).toEqual(cyclic);
    });

    test("caps the website and Discord trees at their respective member limits", async () => {
      await recordWebsiteSignIn(identity(owner, "Profile Owner"));
      await prisma.user.createMany({
        data: largeFamily.map((id) => ({ id, username: id })),
      });
      const ids = [owner, ...largeFamily];
      await prisma.adoption.createMany({
        data: largeFamily
          .map((childId, index) => ({
            parentId: ids[Math.floor(index / 3)]!,
            childId,
          }))
          .reverse(),
      });

      const web = await (await family(owner)).json();
      expect(web).toMatchObject({
        data: {
          members: ids.slice(0, 100).map((id) => ({ id })),
          limitReached: true,
        },
      });
      expect(web).toHaveProperty("data.members.length", 100);
      expect(web).toHaveProperty("data.edges.length", 99);
      expect(await (await family(owner)).json()).toEqual(web);

      const discord = await loadFamilyGraph(owner);
      expect(discord.users).toHaveLength(24);
      expect(discord.truncated).toBe(true);
    });

    test("birthday settings and Discord commands share a date and preserve its timezone", async () => {
      const run = async (
        subcommand: string,
        date?: string,
        timezone?: string,
      ) => {
        const interaction = {
          user: { id: owner, username: "profile-owner", avatar: null },
          defer: async () => {},
          reply: async () => {},
          getOptionValue: (name: string) => (name === "date" ? date : timezone),
        } as unknown as Parameters<CommandExecute>[1];
        await birthdayCommand.subcommands
          .get(subcommand)!
          .execute(client, interaction);
      };
      await run("set", "2000-02-29", "America/New_York");
      expect(await (await settings(owner)).json()).toMatchObject({
        data: { birthday: { month: 2, day: 29 } },
      });
      expect(
        (await settings(owner, { birthday: { month: 2, day: 30 } })).status,
      ).toBe(400);
      expect(
        (await settings(owner, { birthday: { month: 5, day: 8 } })).status,
      ).toBe(200);
      expect(
        await prisma.birthday.findUnique({ where: { userId: owner } }),
      ).toMatchObject({ month: 5, day: 8, timezone: "America/New_York" });
      await run("set", "6-9");
      expect(
        await prisma.birthday.findUnique({ where: { userId: owner } }),
      ).toMatchObject({ month: 6, day: 9, timezone: "America/New_York" });
      expect((await settings(owner, { birthday: null })).status).toBe(200);
      expect(
        await prisma.birthday.findUnique({ where: { userId: owner } }),
      ).toBeNull();

      await settings(owner, { birthday: { month: 7, day: 10 } });
      await run("remove");
      expect(await (await settings(owner)).json()).toMatchObject({
        data: { birthday: null },
      });
    });
  },
);
