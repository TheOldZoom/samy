ALTER TABLE "GuildConfig"
  ADD COLUMN "analyticsEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "analyticsRetentionDays" INTEGER NOT NULL DEFAULT 365,
  ADD COLUMN "fakeJoinWindowMinutes" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN "logDefaultChannelId" TEXT,
  ADD COLUMN "logMessagesEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logMessagesChannelId" TEXT,
  ADD COLUMN "logMembersEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logMembersChannelId" TEXT,
  ADD COLUMN "logModerationEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logModerationChannelId" TEXT,
  ADD COLUMN "logChannelsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logChannelsChannelId" TEXT,
  ADD COLUMN "logRolesEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logRolesChannelId" TEXT,
  ADD COLUMN "logServerEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logServerChannelId" TEXT,
  ADD COLUMN "logVoiceEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logVoiceChannelId" TEXT,
  ADD COLUMN "logInvitesEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "logInvitesChannelId" TEXT,
  ADD COLUMN "logIgnoredChannelIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "logIgnoredRoleIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "logBotsEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "GuildEvent" (
  "id" TEXT NOT NULL,
  "guildId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "actorId" TEXT,
  "targetId" TEXT,
  "channelId" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}'::JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GuildEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GuildEvent_guildId_createdAt_idx"
  ON "GuildEvent"("guildId", "createdAt");
CREATE INDEX "GuildEvent_guildId_type_createdAt_idx"
  ON "GuildEvent"("guildId", "type", "createdAt");

CREATE TABLE "GuildLogEvent" (
  "id" TEXT NOT NULL,
  "guildId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}'::JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GuildLogEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GuildLogEvent_guildId_createdAt_idx"
  ON "GuildLogEvent"("guildId", "createdAt");
CREATE INDEX "GuildLogEvent_guildId_category_createdAt_idx"
  ON "GuildLogEvent"("guildId", "category", "createdAt");

CREATE TABLE "GuildInviteJoin" (
  "id" TEXT NOT NULL,
  "guildId" TEXT NOT NULL,
  "inviteCode" TEXT,
  "inviterId" TEXT,
  "joinerId" TEXT NOT NULL,
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leftAt" TIMESTAMP(3),
  "fake" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "GuildInviteJoin_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GuildInviteJoin_guildId_joinedAt_idx"
  ON "GuildInviteJoin"("guildId", "joinedAt");
CREATE INDEX "GuildInviteJoin_guildId_inviterId_joinedAt_idx"
  ON "GuildInviteJoin"("guildId", "inviterId", "joinedAt");
CREATE INDEX "GuildInviteJoin_guildId_joinerId_joinedAt_idx"
  ON "GuildInviteJoin"("guildId", "joinerId", "joinedAt");
