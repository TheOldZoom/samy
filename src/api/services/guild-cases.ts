import prisma from "@/libs/Prisma";
import { Prisma, type ModerationCase } from "@/libs/prisma/client";
import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
} from "../http/private-response";

const pageSize = 20;
const maxSearchLength = 160;

type CaseRow = Pick<
  ModerationCase,
  | "number"
  | "type"
  | "userId"
  | "moderatorId"
  | "reason"
  | "durationMs"
  | "expiresAt"
  | "createdAt"
> & {
  userUsername: string | null;
  userAvatar: string | null;
  moderatorUsername: string | null;
  moderatorAvatar: string | null;
};

function caseNumber(value: string) {
  const number = Number(value);
  return /^\d{1,10}$/.test(value) && number > 0 && number <= 2_147_483_647
    ? number
    : null;
}

function searchFilter(search: string) {
  if (!search) return Prisma.empty;
  if (snowflake(search))
    return Prisma.sql`AND (c."userId" = ${search} OR c."moderatorId" = ${search})`;

  const number = caseNumber(search.replace(/^#/, ""));
  if (number !== null) return Prisma.sql`AND c."number" = ${number}`;

  const username =
    search.startsWith("@") && search.length > 1 ? search.slice(1) : search;
  return Prisma.sql`
    AND (
      strpos(lower(affected."username"), lower(${username})) > 0
      OR strpos(lower(moderator."username"), lower(${username})) > 0
      OR strpos(lower(c."reason"), lower(${search})) > 0
    )
  `;
}

export async function guildCases(guildId: string, query: Body) {
  const search = str(query.q).trim();
  const cursor = str(query.before);
  const before = caseNumber(cursor);
  if (cursor && before === null) return fail(400, "Invalid case page");
  if (search.length > maxSearchLength)
    return fail(400, `Search using ${maxSearchLength} characters or fewer`);
  if (search.includes("\0")) return fail(400, "Invalid case search");

  const rows = await prisma.$queryRaw<CaseRow[]>`
    SELECT
      c."number", c."type", c."userId", c."moderatorId", c."reason",
      c."durationMs", c."expiresAt", c."createdAt",
      affected."username" AS "userUsername", affected."avatar" AS "userAvatar",
      moderator."username" AS "moderatorUsername", moderator."avatar" AS "moderatorAvatar"
    FROM "ModerationCase" AS c
    LEFT JOIN "User" AS affected ON affected."id" = c."userId" AND affected."username" <> affected."id"
    LEFT JOIN "User" AS moderator ON moderator."id" = c."moderatorId" AND moderator."username" <> moderator."id"
    WHERE c."guildId" = ${guildId}
      ${before === null ? Prisma.empty : Prisma.sql`AND c."number" < ${before}`}
      ${searchFilter(search)}
    ORDER BY c."number" DESC
    LIMIT ${pageSize + 1}
  `;
  const page = rows.slice(0, pageSize);

  return okay({
    cases: page.map(
      ({
        userId,
        userUsername,
        userAvatar,
        moderatorId,
        moderatorUsername,
        moderatorAvatar,
        durationMs,
        createdAt,
        expiresAt,
        ...item
      }) => ({
        ...item,
        user: { id: userId, username: userUsername, avatar: userAvatar },
        moderator: {
          id: moderatorId,
          username: moderatorUsername,
          avatar: moderatorAvatar,
        },
        durationMs: durationMs?.toString() ?? null,
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt?.toISOString() ?? null,
      }),
    ),
    nextBefore: rows.length > pageSize ? page[pageSize - 1]!.number : null,
  });
}
