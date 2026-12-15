CREATE TYPE "GuildMembershipEventKind" AS ENUM ('JOIN', 'LEAVE');

CREATE TABLE "GuildMembershipEvent" (
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "GuildMembershipEventKind" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "isBot" BOOLEAN NOT NULL,

    CONSTRAINT "GuildMembershipEvent_pkey" PRIMARY KEY ("guildId", "userId", "occurredAt", "kind")
);

CREATE INDEX "GuildMembershipEvent_guildId_occurredAt_idx" ON "GuildMembershipEvent"("guildId", "occurredAt");
