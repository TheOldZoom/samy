ALTER TABLE "GuildConfig"
ADD COLUMN "birthdayEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "birthdayChannelId" TEXT,
ADD COLUMN "birthdayRoleId" TEXT,
ADD COLUMN "birthdayMessage" TEXT;

CREATE TABLE "Birthday" (
    "userId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "day" INTEGER NOT NULL,
    "timezone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Birthday_pkey" PRIMARY KEY ("userId", "guildId")
);

CREATE INDEX "Birthday_guildId_month_day_idx" ON "Birthday"("guildId", "month", "day");

CREATE TABLE "BirthdayAnnouncement" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BirthdayAnnouncement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BirthdayAnnouncement_guildId_userId_date_key" ON "BirthdayAnnouncement"("guildId", "userId", "date");
CREATE INDEX "BirthdayAnnouncement_date_idx" ON "BirthdayAnnouncement"("date");

ALTER TABLE "Birthday"
ADD CONSTRAINT "Birthday_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Birthday"
ADD CONSTRAINT "Birthday_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "GuildConfig"("guildId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BirthdayAnnouncement"
ADD CONSTRAINT "BirthdayAnnouncement_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "GuildConfig"("guildId") ON DELETE CASCADE ON UPDATE CASCADE;