ALTER TABLE "GuildConfig"
ADD COLUMN "verificationEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "verificationRoleId" TEXT,
ADD COLUMN "verificationLogChannelId" TEXT,
ADD COLUMN "verificationAccountAgeEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "verificationAccountAgeDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN "verificationJoinBurstEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "verificationJoinBurstCount" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN "verificationJoinBurstWindowMinutes" INTEGER NOT NULL DEFAULT 5;

CREATE TABLE "VerificationToken" (
    "tokenHash" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "VerificationToken_pkey" PRIMARY KEY ("tokenHash")
);

CREATE INDEX "VerificationToken_expiresAt_idx" ON "VerificationToken"("expiresAt");
CREATE INDEX "VerificationToken_guildId_userId_createdAt_idx" ON "VerificationToken"("guildId", "userId", "createdAt");

CREATE TABLE "VerificationFlag" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountAgeDays" INTEGER,
    "accountAgeLimitDays" INTEGER,
    "joinBurstCount" INTEGER,
    "joinBurstLimit" INTEGER,
    "joinBurstWindowMinutes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedBy" TEXT,

    CONSTRAINT "VerificationFlag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VerificationFlag_tokenHash_key" ON "VerificationFlag"("tokenHash");
CREATE INDEX "VerificationFlag_guildId_reviewedAt_createdAt_idx" ON "VerificationFlag"("guildId", "reviewedAt", "createdAt");
CREATE INDEX "VerificationFlag_reviewedAt_createdAt_idx" ON "VerificationFlag"("reviewedAt", "createdAt");
