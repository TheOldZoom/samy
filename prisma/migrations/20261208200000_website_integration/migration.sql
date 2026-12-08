ALTER TABLE "GuildConfig" ADD COLUMN "publicShowcaseEnabled" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "CommandUsage" ("commandKey" TEXT NOT NULL, "count" BIGINT NOT NULL DEFAULT 0, CONSTRAINT "CommandUsage_pkey" PRIMARY KEY ("commandKey"));
