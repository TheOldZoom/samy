ALTER TABLE "GuildConfig"
ADD COLUMN "showcaseTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "showcaseChannelId" TEXT,
ADD COLUMN "showcaseInviteCode" TEXT,
ADD COLUMN "showcaseInviteCleanup" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "showcaseBumpedAt" TIMESTAMP(3);
