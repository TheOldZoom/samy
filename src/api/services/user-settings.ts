import { z } from "zod";
import { birthdayDateSelect, saveBirthday } from "@/libs/Birthdays";
import { isValidBirthdayDate } from "@/utils/birthday";
import { profilePreferencesSelect } from "./website-profile";
import prisma from "@/libs/Prisma";
import { normalizeTimeZone, TIME_ZONES } from "@/utils/timezone";
import { LANGUAGES } from "@/utils/translation";
import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
} from "../http/private-response";

const profilePreferences = z
  .strictObject({
    shareMessages: z.boolean(),
    shareInvites: z.boolean(),
    shareInviteJoins: z.boolean(),
    shareServerJoins: z.boolean(),
    shareVoice: z.boolean(),
    shareCommands: z.boolean(),
    shareBirthday: z.boolean(),
    shareFamily: z.boolean(),
  })
  .partial();

const birthdayPreference = z
  .strictObject({
    month: z.number(),
    day: z.number(),
  })
  .refine(({ month, day }) => isValidBirthdayDate(month, day))
  .nullable();

const accountSettingsSelect = {
  timezone: true,
  translateLanguage: true,
  websiteProfile: { select: profilePreferencesSelect },
  birthday: { select: birthdayDateSelect },
} as const;

export async function userSettings(userId: string, method: string, body: Body) {
  if (!snowflake(userId)) return fail(400, "User ID required");

  if (method === "GET") {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: accountSettingsSelect,
    });
    return okay({
      timezone: user?.timezone ?? null,
      timeZones: TIME_ZONES.map((id) => ({
        id,
        label: id.replaceAll("_", " "),
      })),
      translateLanguage: user?.translateLanguage ?? null,
      profile: user?.websiteProfile ?? null,
      birthday: user?.birthday ?? null,
      languages: LANGUAGES.map(([id, label]) => ({ id, label })),
    });
  }

  if (method !== "PUT") return fail(405, "Method not allowed");

  // Only the settings present in the body are changed; null clears one.
  const data: {
    timezone?: string | null;
    translateLanguage?: string | null;
  } = {};

  if (body.timezone === null) data.timezone = null;
  else if (body.timezone !== undefined) {
    if (typeof body.timezone !== "string")
      return fail(400, "Choose a valid timezone");
    try {
      data.timezone = normalizeTimeZone(body.timezone);
    } catch {
      return fail(400, "Choose a valid timezone");
    }
  }

  if (body.translateLanguage !== undefined) {
    if (
      body.translateLanguage !== null &&
      !LANGUAGES.some(([code]) => code === body.translateLanguage)
    )
      return fail(400, "Choose a valid language");
    data.translateLanguage = body.translateLanguage as string | null;
  }

  const profile = profilePreferences.safeParse(body.profile ?? {});
  if (!profile.success || body.profile === null)
    return fail(400, "Choose valid profile preferences");

  const birthday = birthdayPreference.optional().safeParse(body.birthday);
  if (!birthday.success) return fail(400, "Choose a valid birthday");

  const hasProfileChanges = Object.keys(profile.data).length > 0;
  const hasUserChanges = Object.keys(data).length > 0;
  if (!hasUserChanges && !hasProfileChanges && birthday.data === undefined)
    return fail(400, "Nothing to save");

  const username = str(body.username).trim().slice(0, 32) || userId;
  const avatar =
    typeof body.avatar === "string" ? body.avatar.slice(0, 512) : null;

  return prisma.$transaction(async (tx) => {
    if (hasProfileChanges) {
      const result = await tx.websiteProfile.updateMany({
        where: { userId },
        data: profile.data,
      });
      if (!result.count) return fail(404, "Profile unavailable");
    }
    if (hasUserChanges) {
      await tx.user.upsert({
        where: { id: userId },
        create: { id: userId, username, avatar, ...data },
        update: data,
      });
    }
    if (birthday.data === null) {
      await tx.birthday.deleteMany({ where: { userId } });
    } else if (birthday.data !== undefined) {
      await tx.user.createMany({
        data: { id: userId, username, avatar },
        skipDuplicates: true,
      });
      await saveBirthday(tx, userId, birthday.data);
    }

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: accountSettingsSelect,
    });
    return okay({
      timezone: user?.timezone ?? null,
      translateLanguage: user?.translateLanguage ?? null,
      profile: user?.websiteProfile ?? null,
      birthday: user?.birthday ?? null,
    });
  });
}
