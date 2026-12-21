import { createHmac, randomBytes } from "node:crypto";
import prisma from "@/libs/Prisma";
import { lockReports, readReportSettings } from "./settings";

export const reportReasons = [
  "Harassment",
  "Spam or scam",
  "Inappropriate content",
  "Server rule violation",
  "Other",
] as const;
const retentionMs = 30 * 24 * 60 * 60_000;
const rateWindowMs = 10 * 60_000;
const maxReports = 5;

export const reportExpiry = () => new Date(Date.now() + retentionMs);

export function reporterKey(secret: string, guildId: string, userId: string) {
  return createHmac("sha256", secret)
    .update(`message-report:${guildId}:${userId}`)
    .digest("hex");
}

export async function acceptReport(input: {
  guildId: string;
  sourceChannelId: string;
  messageId: string;
  reportChannelId: string;
  reporter: string;
  reason: string;
  details: string | null;
}) {
  const {
    guildId,
    sourceChannelId,
    messageId,
    reportChannelId,
    reporter,
    reason,
    details,
  } = input;
  return prisma.$transaction(async (tx) => {
    await lockReports(tx, guildId);
    const settings = await readReportSettings(guildId, tx);
    if (
      !settings.reportsEnabled ||
      settings.reportChannelId !== reportChannelId
    )
      return {
        error: "Message reporting settings changed. Open Report Message again.",
      };

    const key = { guildId_messageId: { guildId, messageId } };
    let report = await tx.messageReport.findUnique({ where: key });
    if (report && report.expiresAt <= new Date()) {
      await tx.messageReport.delete({ where: { id: report.id } });
      report = null;
    }
    if (report && report.status !== "OPEN")
      return {
        error:
          "Moderators are handling this report or have already resolved it.",
      };

    const submitted =
      report &&
      (await tx.messageReportSubmission.findUnique({
        where: { reportId_reporter: { reportId: report.id, reporter } },
      }));
    if (submitted && report?.notice !== "PENDING")
      return { error: "You already reported this message." };
    if (!submitted) {
      const count = await tx.messageReportSubmission.count({
        where: {
          guildId,
          reporter,
          createdAt: { gt: new Date(Date.now() - rateWindowMs) },
        },
      });
      if (count >= maxReports)
        return {
          error: "You can submit up to five reports every ten minutes.",
        };
    }
    if (report) {
      const open = await tx.messageReport.updateMany({
        where: { id: report.id, status: "OPEN" },
        data: { expiresAt: submitted ? report.expiresAt : reportExpiry() },
      });
      if (!open.count)
        return {
          error:
            "Moderators are handling this report or have already resolved it.",
        };
    } else {
      report = await tx.messageReport.create({
        data: {
          id: randomBytes(12).toString("hex"),
          guildId,
          sourceChannelId,
          messageId,
          reportChannelId,
          expiresAt: reportExpiry(),
        },
      });
    }
    if (!submitted) {
      await tx.messageReportSubmission.create({
        data: { reportId: report.id, guildId, reporter, reason, details },
      });
    }
    const sendNotice = report.notice === "PENDING";
    if (sendNotice)
      report = await tx.messageReport.update({
        where: { id: report.id },
        data: { notice: "SENDING", reportChannelId },
      });
    return { report, sendNotice };
  });
}

export async function expireReports() {
  await prisma.messageReport.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });
}
