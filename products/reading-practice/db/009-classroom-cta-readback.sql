BEGIN;
ALTER TABLE reading_practice.binding ADD COLUMN IF NOT EXISTS classroom_cta_boundary text;
ALTER TABLE reading_practice.binding ADD COLUMN IF NOT EXISTS classroom_cta_revision text;
COMMIT;
