ALTER TABLE "MusicProfile"
ADD COLUMN "playingTemplate" TEXT,
ADD COLUMN "lastPlayedTemplate" TEXT;

UPDATE "MusicProfile"
SET "playingTemplate" = "template", "lastPlayedTemplate" = "template"
WHERE "template" IS NOT NULL;
