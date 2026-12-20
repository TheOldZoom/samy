-- The global-birthday migration copies from Birthday_old. Only rename the
-- per-server table so databases already using global birthdays are unchanged.
DO $$
BEGIN
    IF to_regclass('"Birthday_old"') IS NULL AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'Birthday'
          AND column_name = 'guildId'
    ) THEN
        ALTER TABLE "Birthday" RENAME TO "Birthday_old";
    END IF;
END $$;
