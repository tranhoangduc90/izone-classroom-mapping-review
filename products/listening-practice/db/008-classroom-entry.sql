BEGIN;
ALTER TABLE listening_practice.classroom_delivery ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS classroom_delivery_id ON listening_practice.classroom_delivery(id);
ALTER TABLE listening_practice.binding ALTER COLUMN assignment_id DROP NOT NULL;
ALTER TABLE listening_practice.binding ADD COLUMN IF NOT EXISTS classroom_delivery_id uuid REFERENCES listening_practice.classroom_delivery(id);
ALTER TABLE listening_practice.binding ADD COLUMN IF NOT EXISTS classroom_google_user_id text;
ALTER TABLE listening_practice.binding ADD COLUMN IF NOT EXISTS classroom_submission_id text;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='binding_source_check' AND conrelid='listening_practice.binding'::regclass) THEN
  ALTER TABLE listening_practice.binding ADD CONSTRAINT binding_source_check CHECK(
    (assignment_id IS NOT NULL AND classroom_delivery_id IS NULL AND classroom_google_user_id IS NULL AND classroom_submission_id IS NULL)
    OR (assignment_id IS NULL AND classroom_delivery_id IS NOT NULL AND classroom_google_user_id IS NOT NULL
     AND classroom_submission_id IS NOT NULL AND document_id IS NOT NULL AND tab_id IS NOT NULL));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS classroom_binding_owner ON listening_practice.binding(classroom_delivery_id,classroom_google_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS classroom_binding_submission ON listening_practice.binding(classroom_delivery_id,classroom_submission_id);
COMMIT;
