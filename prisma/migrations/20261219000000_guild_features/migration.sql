CREATE TABLE "GuildFeatureSetting" (
    "guildId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN,
    "config" JSONB NOT NULL DEFAULT '{}',
    CONSTRAINT "GuildFeatureSetting_pkey" PRIMARY KEY ("guildId", "key")
);

CREATE TABLE "GuildFeatureAudit" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GuildFeatureAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GuildFeatureAudit_guildId_createdAt_idx" ON "GuildFeatureAudit"("guildId", "createdAt");

CREATE TABLE "GuildStickyMessage" (
    "guildId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GuildStickyMessage_pkey" PRIMARY KEY ("guildId", "channelId")
);
