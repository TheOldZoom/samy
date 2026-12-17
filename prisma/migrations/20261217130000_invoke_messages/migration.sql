CREATE TABLE "InvokeMessage" (
  "guildId" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "InvokeMessage_pkey" PRIMARY KEY ("guildId", "target", "type")
);
