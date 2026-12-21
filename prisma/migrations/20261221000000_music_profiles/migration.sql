CREATE TABLE "MusicProfile" (
    "userId" TEXT NOT NULL,
    "provider" TEXT,
    "base" TEXT,
    "account" TEXT,
    "credential" TEXT,
    "share" BOOLEAN NOT NULL DEFAULT false,
    "template" TEXT,
    CONSTRAINT "MusicProfile_pkey" PRIMARY KEY ("userId")
);
