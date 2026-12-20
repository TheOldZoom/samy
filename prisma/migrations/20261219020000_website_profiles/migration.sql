CREATE TABLE "WebsiteProfile" (
    "userId" TEXT NOT NULL,
    "signedInAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "username" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "avatar" TEXT,
    "banner" TEXT,
    "accentColor" INTEGER,
    "shareMessages" BOOLEAN NOT NULL DEFAULT true,
    "shareInvites" BOOLEAN NOT NULL DEFAULT true,
    "shareInviteJoins" BOOLEAN NOT NULL DEFAULT true,
    "shareServerJoins" BOOLEAN NOT NULL DEFAULT true,
    "shareVoice" BOOLEAN NOT NULL DEFAULT true,
    "shareCommands" BOOLEAN NOT NULL DEFAULT true,
    "shareBirthday" BOOLEAN NOT NULL DEFAULT false,
    "shareFamily" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "WebsiteProfile_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "WebsiteProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "GuildEvent_type_actorId_idx" ON "GuildEvent"("type", "actorId");
CREATE INDEX "GuildEvent_type_targetId_idx" ON "GuildEvent"("type", "targetId");
