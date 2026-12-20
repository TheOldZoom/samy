import prisma from "@/libs/Prisma";
import { birthdayDateSelect } from "@/libs/Birthdays";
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
  shareInvites: true,
  shareInviteJoins: true,
  shareServerJoins: true,
  shareVoice: true,
  shareCommands: true,
  shareBirthday: true,
  shareFamily: true,
} as const;

const identitySelect = {
  username: true,
  displayName: true,
  avatar: true,
  banner: true,
  accentColor: true,
} as const;

export function ensureDiscordUser({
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
  await ensureDiscordUser({ id, ...identity });
  await prisma.websiteProfile.upsert({
    where: { userId: id },
    create: { userId: id, ...identity },
    update: identity,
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
  const { id, ...identity } =
    discord && "user" in discord && discord.user.id === userId
      ? discord.user
      : {
          id: userId,
          username,
          avatar,
          displayName: username,
          banner: null,
          accentColor: null,
        };

  await ensureDiscordUser({ id, ...identity });
  await prisma.websiteProfile.createMany({
    data: { userId, ...identity },
    skipDuplicates: true,
  });
  return okay({ userId });
}

const activityFields = {
  messages: "shareMessages",
  invites: "shareInvites",
  inviteJoins: "shareInviteJoins",
  serverJoins: "shareServerJoins",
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
      COUNT(*) FILTER (WHERE type = 'invite_create')::float8 AS invites,
      COUNT(*) FILTER (WHERE type = 'invite_use')::float8 AS "inviteJoins",
      COUNT(*) FILTER (WHERE type = 'member_join')::float8 AS "serverJoins",
      COALESCE(SUM(CASE WHEN metadata->>'durationSeconds' ~ '^[0-9]{1,12}([.][0-9]+)?$'
        THEN (metadata->>'durationSeconds')::float8 ELSE 0 END)
        FILTER (WHERE type = 'voice_leave'), 0) AS "voiceSeconds",
      COUNT(*) FILTER (WHERE type = 'command_used')::float8 AS commands
    FROM "GuildEvent"
    WHERE ("actorId" = ${userId} AND type IN ('message_create', 'invite_create', 'invite_use', 'voice_leave', 'command_used'))
       OR ("targetId" = ${userId} AND type = 'member_join')
  `;
  if (!activity) throw new Error("Profile activity query returned no totals");
  return activity;
}

const relativeSelect = {
  username: true,
  websiteProfile: {
    select: { displayName: true, shareFamily: true },
  },
} as const;

async function profileFamily(userId: string, owner: boolean) {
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
        shareFamily: boolean;
      } | null;
    }>,
  ) => ({
    count: relatives.length,
    names: relatives
      .flatMap(({ username, websiteProfile }) =>
        owner || websiteProfile?.shareFamily
          ? [websiteProfile?.displayName ?? username]
          : [],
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
  const [activity, birthday, family] = await Promise.all([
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
    owner || profile.shareFamily ? profileFamily(userId, owner) : undefined,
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
    family,
  });
}
