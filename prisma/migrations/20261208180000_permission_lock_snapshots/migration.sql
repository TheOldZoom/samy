CREATE TABLE "PermissionLockSnapshot" (
    "kind" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "allow" BIGINT NOT NULL,
    "deny" BIGINT NOT NULL,

    CONSTRAINT "PermissionLockSnapshot_pkey" PRIMARY KEY ("kind","guildId","channelId","roleId")
);

CREATE TABLE "JailedMember" (
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,

    CONSTRAINT "JailedMember_pkey" PRIMARY KEY ("guildId","userId")
);
