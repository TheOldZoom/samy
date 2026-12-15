import prisma from "@/libs/Prisma";
import { normalizeTimeZone, TIME_ZONES } from "@/utils/timezone";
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
      select: { timezone: true },
    });
    return okay({
      timezone: user?.timezone ?? null,
      timeZones: TIME_ZONES.map((id) => ({
        id,
        label: id.replaceAll("_", " "),
      })),
    });
  }

  if (method !== "PUT") return fail(405, "Method not allowed");
  if (body.timezone === null) {
    await prisma.user.updateMany({
      where: { id: userId },
      data: { timezone: null },
    });
    return okay({ timezone: null });
  }
  if (typeof body.timezone !== "string")
    return fail(400, "Choose a timezone or clear the saved timezone");

  let timezone: string;
  try {
    timezone = normalizeTimeZone(body.timezone);
  } catch {
    return fail(400, "Choose a valid timezone");
  }

  const username = str(body.username).trim().slice(0, 32) || userId;
  const avatar =
    typeof body.avatar === "string" ? body.avatar.slice(0, 512) : null;
  await prisma.user.upsert({
    where: { id: userId },
    create: { id: userId, username, avatar, timezone },
    update: { timezone },
  });
  return okay({ timezone });
}
