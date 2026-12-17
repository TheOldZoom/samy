CREATE TABLE "GuildLogWebhook" (
  "id" TEXT NOT NULL,
  "guildId" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "webhookId" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GuildLogWebhook_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GuildLogWebhook_guildId_channelId_key"
  ON "GuildLogWebhook"("guildId", "channelId");
CREATE INDEX "GuildLogWebhook_guildId_idx"
  ON "GuildLogWebhook"("guildId");
