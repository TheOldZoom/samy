ALTER TABLE "GuildConfig"
    ADD COLUMN "reportsEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "reportChannelId" TEXT;

CREATE TYPE "MessageReportStatus" AS ENUM ('OPEN', 'DELETING', 'DISMISSED', 'REMOVED');
CREATE TYPE "MessageReportNotice" AS ENUM ('PENDING', 'SENDING', 'SENT');

CREATE TABLE "MessageReport" (
    "id" TEXT PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "sourceChannelId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "reportChannelId" TEXT NOT NULL,
    "status" "MessageReportStatus" NOT NULL DEFAULT 'OPEN',
    "notice" "MessageReportNotice" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "deleteClaim" TEXT,
    "deleteClaimUntil" TIMESTAMP(3)
);

CREATE TABLE "MessageReportSubmission" (
    "reportId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "reporter" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MessageReportSubmission_pkey" PRIMARY KEY ("reportId", "reporter"),
    CONSTRAINT "MessageReportSubmission_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "MessageReport"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "MessageReport_guildId_messageId_key" ON "MessageReport"("guildId", "messageId");
CREATE INDEX "MessageReport_expiresAt_idx" ON "MessageReport"("expiresAt");
CREATE INDEX "MessageReportSubmission_guildId_reporter_createdAt_idx" ON "MessageReportSubmission"("guildId", "reporter", "createdAt");
