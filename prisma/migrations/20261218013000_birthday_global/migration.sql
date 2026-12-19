ALTER TABLE "Birthday_old" DROP CONSTRAINT "Birthday_pkey";

CREATE TABLE "Birthday" (
    "userId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "day" INTEGER NOT NULL,
    "timezone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Birthday_pkey" PRIMARY KEY ("userId")
);

INSERT INTO "Birthday" ("userId", "month", "day", "timezone", "createdAt", "updatedAt")
SELECT DISTINCT ON ("userId") "userId", "month", "day", "timezone", "createdAt", "updatedAt"
FROM "Birthday_old"
ORDER BY "userId", "createdAt" DESC;

DROP TABLE "Birthday_old";

ALTER TABLE "Birthday"
ADD CONSTRAINT "Birthday_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Birthday_month_day_idx" ON "Birthday"("month", "day");