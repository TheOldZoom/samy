import prisma from "@/libs/Prisma";
import { familyGenerations, loadFamilyGraph } from "@/utils/family";
import { birthdayDateSelect } from "@/libs/Birthdays";
import { saveDiscordUser } from "@/utils/userCache";
import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
} from "../http/private-response";
import { loadDiscordIdentity, type DiscordIdentity } from "./discord-website";

export const profilePreferencesSelect = {
  shareMessages: true,
  shareInviteJoins: true,
  shareVoice: true,
  shareCommands: true,
  shareBirthday: true,
  shareTimezone: true,
} as const;

const identitySelect = {
  username: true,
  displayName: true,
  avatar: true,
  banner: true,
  accentColor: true,
} as const;

function ensureDiscordUser({
  id,
  username,
  avatar,
}: Pick<DiscordIdentity, "id" | "username" | "avatar">) {
  return prisma.user.createMany({
    data: { id, username, avatar },
    skipDuplicates: true,
  });
}

export async function recordWebsiteSignIn({
  id,
  ...identity
}: DiscordIdentity) {
  await prisma.$transaction(async (db) => {
    await saveDiscordUser({ id, ...identity }, db);
    await db.websiteProfile.upsert({
      where: { userId: id },
      create: { userId: id, ...identity },
      update: identity,
    });
  });
}

export async function websiteProfileSession(userId: string, body: Body) {
  if (!snowflake(userId)) return fail(400, "User ID required");
  const existing = await prisma.websiteProfile.findUnique({
    where: { userId },
    select: { userId: true },
  });
  if (existing) return okay(existing);

  const username = str(body.username).trim().slice(0, 32);
  if (!username) return fail(400, "Discord username required");
  const avatar =
    typeof body.avatar === "string" ? body.avatar.slice(0, 128) : null;
  const accessToken = str(body.accessToken);
  const discord =
    accessToken && accessToken.length <= 8192
      ? await loadDiscordIdentity(accessToken).catch(() => null)
      : null;
  if (discord && "user" in discord && discord.user.id === userId) {
    await recordWebsiteSignIn(discord.user);
    return okay({ userId });
  }

  await ensureDiscordUser({ id: userId, username, avatar });
  await prisma.websiteProfile.createMany({
    data: { userId, username, avatar, displayName: username },
    skipDuplicates: true,
  });
  return okay({ userId });
}

const activityFields = {
  messages: "shareMessages",
  inviteJoins: "shareInviteJoins",
  voiceSeconds: "shareVoice",
  commands: "shareCommands",
} as const;

type ProfileActivity = Record<keyof typeof activityFields, number>;

async function profileActivity(userId: string) {
  const [activity] = await prisma.$queryRaw<ProfileActivity[]>`
    SELECT
      COALESCE(SUM(CASE WHEN metadata->>'count' ~ '^[0-9]{1,12}$'
        THEN (metadata->>'count')::float8 ELSE 1 END)
        FILTER (WHERE type = 'message_create'), 0) AS messages,
      COUNT(*) FILTER (WHERE type = 'invite_use')::float8 AS "inviteJoins",
      COALESCE(SUM(CASE WHEN metadata->>'durationSeconds' ~ '^[0-9]{1,12}([.][0-9]+)?$'
        THEN (metadata->>'durationSeconds')::float8 ELSE 0 END)
        FILTER (WHERE type = 'voice_leave'), 0) AS "voiceSeconds",
      COUNT(*) FILTER (WHERE type = 'command_used')::float8 AS commands
    FROM "GuildEvent"
    WHERE "actorId" = ${userId}
      AND type IN ('message_create', 'invite_use', 'voice_leave', 'command_used')
  `;
  if (!activity) throw new Error("Profile activity query returned no totals");
  return activity;
}

const relativeSelect = {
  username: true,
  websiteProfile: {
    select: { displayName: true },
  },
} as const;

async function profileFamily(userId: string) {
  const { marriageMembership, parentAdoptions, childAdoptions } =
    await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        marriageMembership: {
          select: {
            marriage: {
              select: {
                members: {
                  where: { userId: { not: userId } },
                  select: { user: { select: relativeSelect } },
                },
              },
            },
          },
        },
        parentAdoptions: { select: { child: { select: relativeSelect } } },
        childAdoptions: { select: { parent: { select: relativeSelect } } },
      },
    });

  const group = (
    relatives: Array<{
      username: string;
      websiteProfile: {
        displayName: string;
      } | null;
    }>,
  ) => ({
    count: relatives.length,
    names: relatives
      .map(
        ({ username, websiteProfile }) =>
          websiteProfile?.displayName ?? username,
      )
      .sort((a, b) => a.localeCompare(b)),
  });

  return {
    spouses: group(
      marriageMembership?.marriage.members.map(({ user }) => user) ?? [],
    ),
    parents: group(childAdoptions.map(({ parent }) => parent)),
    children: group(parentAdoptions.map(({ child }) => child)),
  };
}

export async function getWebsiteProfile(userId: string, viewerId: string) {
  const unavailable = fail(404, "Profile unavailable");
  if (!snowflake(userId)) return unavailable;
  const profile = await prisma.websiteProfile.findUnique({
    where: { userId },
    select: { ...identitySelect, ...profilePreferencesSelect },
  });
  const owner = userId === viewerId;
  if (!profile) return unavailable;

  const fields = (
    Object.keys(activityFields) as Array<keyof ProfileActivity>
  ).filter((field) => owner || profile[activityFields[field]]);
  const [activity, birthday, account, family] = await Promise.all([
    fields.length > 0
      ? profileActivity(userId).then((totals) =>
          Object.fromEntries(fields.map((field) => [field, totals[field]])),
        )
      : undefined,
    owner || profile.shareBirthday
      ? prisma.birthday.findUnique({
          where: { userId },
          select: birthdayDateSelect,
        })
      : undefined,
    owner || profile.shareTimezone
      ? prisma.user.findUnique({
          // Recheck visitor access in the same query that reads the timezone.
          where: {
            id: userId,
            websiteProfile: owner ? undefined : { shareTimezone: true },
          },
          select: { timezone: true },
        })
      : undefined,
    profileFamily(userId),
  ]);

  return okay({
    id: userId,
    username: profile.username,
    displayName: profile.displayName,
    avatar: profile.avatar,
    banner: profile.banner,
    accentColor: profile.accentColor,
    activity,
    birthday,
    timezone: account?.timezone ?? undefined,
    family,
  });
}

const WEBSITE_FAMILY_LIMIT = 100;

export async function getWebsiteFamily(userId: string) {
  const unavailable = fail(404, "Family page unavailable");
  if (!snowflake(userId)) return unavailable;

  return prisma.$transaction(
    async (db) => {
      const profile = await db.websiteProfile.findUnique({
        where: { userId },
        select: { userId: true },
      });
      if (!profile) return unavailable;

      const graph = await loadFamilyGraph(userId, WEBSITE_FAMILY_LIMIT, {
        db,
        deterministic: true,
      });
      const generations = familyGenerations(userId, graph.users, graph.edges);
      const profiles = await db.websiteProfile.findMany({
        where: { userId: { in: graph.ids } },
        select: {
          userId: true,
          displayName: true,
        },
      });
      const appearance = new Map(
        profiles.map((member) => [member.userId, member]),
      );
      const users = new Map(graph.users.map((member) => [member.id, member]));

      return okay({
        rootId: userId,
        members: graph.ids.map((id) => {
          const member = users.get(id)!;
          const website = appearance.get(id);
          return {
            id,
            username: member.username,
            displayName: website?.displayName ?? member.username,
            avatar: member.avatar,
            generation: generations.get(id)!,
            hasProfile: website !== undefined,
          };
        }),
        edges: graph.edges,
        limitReached: graph.ids.length === WEBSITE_FAMILY_LIMIT,
      });
    },
    { isolationLevel: "RepeatableRead" },
  );
}
