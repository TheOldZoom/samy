CREATE TYPE "ConfessionMode" AS ENUM ('APPROVAL', 'AUTOMATIC');
CREATE TYPE "ConfessionStatus" AS ENUM ('PENDING', 'PUBLISHING', 'PUBLISHED', 'REJECTED', 'FAILED', 'UNCERTAIN', 'EXPIRED');

ALTER TABLE "GuildConfig"
    ADD COLUMN "confessionEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "confessionMode" "ConfessionMode" NOT NULL DEFAULT 'APPROVAL',
    ADD COLUMN "confessionPublicChannelId" TEXT,
    ADD COLUMN "confessionReviewChannelId" TEXT,
    ADD COLUMN "confessionCooldownSeconds" INTEGER NOT NULL DEFAULT 300,
    ADD COLUMN "confessionRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "Confession" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "publicChannelId" TEXT NOT NULL,
    "reviewChannelId" TEXT,
    "status" "ConfessionStatus" NOT NULL,
    "text" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Confession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ConfessionCooldown" (
    "guildId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ConfessionCooldown_pkey" PRIMARY KEY ("guildId", "digest")
);

CREATE INDEX "Confession_guildId_createdAt_idx" ON "Confession"("guildId", "createdAt");
CREATE INDEX "Confession_guildId_status_createdAt_idx" ON "Confession"("guildId", "status", "createdAt");
CREATE INDEX "Confession_createdAt_idx" ON "Confession"("createdAt");
CREATE INDEX "Confession_status_updatedAt_idx" ON "Confession"("status", "updatedAt");
CREATE INDEX "ConfessionCooldown_expiresAt_idx" ON "ConfessionCooldown"("expiresAt");
