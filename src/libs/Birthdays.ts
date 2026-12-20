import type { Prisma } from "@/libs/prisma/client";
import type { BirthdayDate } from "@/utils/birthday";

export const birthdayDateSelect = { month: true, day: true } as const;

export async function saveBirthday(
  db: Prisma.TransactionClient,
  userId: string,
  date: BirthdayDate,
  timezone?: string,
) {
  const defaultZone =
    timezone ??
    (
      await db.user.findUnique({
        where: { id: userId },
        select: { timezone: true },
      })
    )?.timezone ??
    "UTC";

  return db.birthday.upsert({
    where: { userId },
    create: { userId, ...date, timezone: defaultZone },
    update: { ...date, ...(timezone === undefined ? {} : { timezone }) },
  });
}
