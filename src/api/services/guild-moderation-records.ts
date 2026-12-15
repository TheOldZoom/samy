import prisma from "@/libs/Prisma";
import { fail, okay, str, type Body } from "../http/private-response";

const pageSize = 20;
const maxPage = 1_000;
const maxSearchLength = 160;

type RecordKind = "warnings" | "notes";
type RecordProfile = {
  id: string;
  username: string | null;
  avatar: string | null;
};
type ModerationRecord = {
  id: string;
  userId: string;
  authorId: string;
  content: string;
  createdAt: Date;
};

function requestedPage(value: unknown) {
  const raw = str(value);
  if (!raw) return 1;
  if (!/^\d{1,4}$/.test(raw)) return null;
  const page = Number(raw);
  return page >= 1 && page <= maxPage ? page : null;
}

export async function guildModerationRecords(
  guildId: string,
  kind: RecordKind,
  query: Body,
) {
  const search = str(query.q).trim();
  const page = requestedPage(query.page);
  if (page === null) return fail(400, "Invalid records page");
  if (search.length > maxSearchLength)
    return fail(400, `Search using ${maxSearchLength} characters or fewer`);
  if (search.includes("\0")) return fail(400, "Invalid record search");

  const skip = (page - 1) * pageSize;
  let records: ModerationRecord[];
  if (kind === "warnings") {
    const warnings = await prisma.warning.findMany({
      where: {
        guildId,
        ...(search
          ? {
              OR: [
                { userId: search },
                { moderatorId: search },
                { reason: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: pageSize + 1,
      select: {
        id: true,
        userId: true,
        moderatorId: true,
        reason: true,
        createdAt: true,
      },
    });
    records = warnings.map((warning) => ({
      id: warning.id,
      userId: warning.userId,
      authorId: warning.moderatorId,
      content: warning.reason,
      createdAt: warning.createdAt,
    }));
  } else {
    const notes = await prisma.memberNote.findMany({
      where: {
        guildId,
        ...(search
          ? {
              OR: [
                { userId: search },
                { authorId: search },
                { content: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: pageSize + 1,
      select: {
        id: true,
        userId: true,
        authorId: true,
        content: true,
        createdAt: true,
      },
    });
    records = notes;
  }

  const pageRecords = records.slice(0, pageSize);
  const profileIds = [
    ...new Set(
      pageRecords.flatMap(({ userId, authorId }) => [userId, authorId]),
    ),
  ];
  const profiles = await prisma.user.findMany({
    where: { id: { in: profileIds } },
    select: { id: true, username: true, avatar: true },
  });
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const getProfile = (id: string): RecordProfile => ({
    id,
    username: profileById.get(id)?.username ?? null,
    avatar: profileById.get(id)?.avatar ?? null,
  });

  return okay({
    records: pageRecords.map((record) => ({
      id: record.id,
      member: getProfile(record.userId),
      author: getProfile(record.authorId),
      content: record.content,
      createdAt: record.createdAt.toISOString(),
    })),
    page,
    previousPage: page > 1 ? page - 1 : null,
    nextPage: records.length > pageSize ? page + 1 : null,
  });
}
