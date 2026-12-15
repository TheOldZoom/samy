CREATE TABLE "ShowcaseBump" (
    "guildId" TEXT NOT NULL,
    "bumpedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShowcaseBump_pkey" PRIMARY KEY ("guildId", "bumpedAt"),
    CONSTRAINT "ShowcaseBump_guildId_fkey" FOREIGN KEY ("guildId")
        REFERENCES "GuildConfig"("guildId") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "ShowcaseBump" ("guildId", "bumpedAt")
SELECT "guildId", "showcaseBumpedAt"
FROM "GuildConfig"
WHERE "showcaseBumpCount" = 1 AND "showcaseBumpedAt" IS NOT NULL;
