-- CreateTable
CREATE TABLE "AutoModConfig" (
    "guildId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "expiryDays" INTEGER NOT NULL DEFAULT 30,
    "steps" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "AutoModConfig_pkey" PRIMARY KEY ("guildId")
);

-- CreateTable
CREATE TABLE "AutoModRule" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "definition" JSONB NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "AutoModRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutoModRuleRevision" (
    "ruleId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutoModRuleRevision_pkey" PRIMARY KEY ("ruleId","revision")
);

-- CreateTable
CREATE TABLE "AutoModNativeRule" (
    "ruleId" TEXT NOT NULL,
    "discordId" TEXT,
    "guildId" TEXT NOT NULL,
    "adopted" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "snapshot" JSONB,

    CONSTRAINT "AutoModNativeRule_pkey" PRIMARY KEY ("ruleId")
);

-- CreateTable
CREATE TABLE "AutoModException" (
    "guildId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,

    CONSTRAINT "AutoModException_pkey" PRIMARY KEY ("guildId","ruleId","kind","targetId")
);

-- CreateTable
CREATE TABLE "AutoModIncident" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channelId" TEXT,
    "messageId" TEXT,
    "content" TEXT,
    "matches" JSONB NOT NULL,
    "native" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "caseId" TEXT,
    "caseNumber" INTEGER,

    CONSTRAINT "AutoModIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutoModStrike" (
    "incidentId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weight" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "reversedAt" TIMESTAMP(3),
    "reversedBy" TEXT,
    "reversalReason" TEXT,

    CONSTRAINT "AutoModStrike_pkey" PRIMARY KEY ("incidentId")
);

-- CreateTable
CREATE TABLE "AutoModActionAttempt" (
    "incidentId" TEXT NOT NULL,
    "slot" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "detail" TEXT,
    "payload" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutoModActionAttempt_pkey" PRIMARY KEY ("incidentId","slot")
);

-- CreateIndex
CREATE INDEX "AutoModRule_guildId_deleted_idx" ON "AutoModRule"("guildId", "deleted");

-- CreateIndex
CREATE UNIQUE INDEX "AutoModNativeRule_discordId_key" ON "AutoModNativeRule"("discordId");

-- CreateIndex
CREATE INDEX "AutoModNativeRule_guildId_idx" ON "AutoModNativeRule"("guildId");

-- CreateIndex
CREATE INDEX "AutoModIncident_guildId_userId_createdAt_idx" ON "AutoModIncident"("guildId", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "AutoModIncident_guildId_createdAt_id_idx" ON "AutoModIncident"("guildId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "AutoModIncident_processedAt_dueAt_idx" ON "AutoModIncident"("processedAt", "dueAt");

-- CreateIndex
CREATE INDEX "AutoModIncident_createdAt_idx" ON "AutoModIncident"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutoModIncident_guildId_messageId_key" ON "AutoModIncident"("guildId", "messageId");

-- CreateIndex
CREATE INDEX "AutoModStrike_guildId_userId_expiresAt_idx" ON "AutoModStrike"("guildId", "userId", "expiresAt");

-- CreateIndex
CREATE INDEX "AutoModActionAttempt_status_updatedAt_idx" ON "AutoModActionAttempt"("status", "updatedAt");

-- AddForeignKey
ALTER TABLE "AutoModRuleRevision" ADD CONSTRAINT "AutoModRuleRevision_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutoModRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutoModNativeRule" ADD CONSTRAINT "AutoModNativeRule_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutoModRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutoModStrike" ADD CONSTRAINT "AutoModStrike_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "AutoModIncident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutoModActionAttempt" ADD CONSTRAINT "AutoModActionAttempt_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "AutoModIncident"("id") ON DELETE CASCADE ON UPDATE CASCADE;
