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

export async function userSettings(userId: string, method: string, body: Body) {
  if (!snowflake(userId)) return fail(400, "User ID required");

  if (method === "GET") {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true, translateLanguage: true },
    });
    return okay({
      timezone: user?.timezone ?? null,
      timeZones: TIME_ZONES.map((id) => ({
        id,
        label: id.replaceAll("_", " "),
      })),
      translateLanguage: user?.translateLanguage ?? null,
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

  if (!Object.keys(data).length) return fail(400, "Nothing to save");

  const username = str(body.username).trim().slice(0, 32) || userId;
  const avatar =
    typeof body.avatar === "string" ? body.avatar.slice(0, 512) : null;
  const user = await prisma.user.upsert({
    where: { id: userId },
    create: { id: userId, username, avatar, ...data },
    update: data,
    select: { timezone: true, translateLanguage: true },
  });
  return okay(user);
}
