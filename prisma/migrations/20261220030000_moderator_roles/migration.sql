ALTER TABLE "ModerationConfig"
ADD COLUMN "moderatorRoleIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "ModeratorCommandGrant" (
    "guildId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "roleIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "pending" JSONB,
    CONSTRAINT "ModeratorCommandGrant_pkey" PRIMARY KEY ("guildId", "commandId")
);
