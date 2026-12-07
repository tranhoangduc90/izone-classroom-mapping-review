-- Preserve already active prompt deliveries. A subsequently registered delivery
-- only applies to units created after registration, even if Classroom published earlier.
BEGIN;

ALTER TABLE speaking_homework.doctor_prompt_delivery
  ADD COLUMN activated_at timestamptz;

ALTER TABLE speaking_homework.doctor_prompt_delivery
  ALTER COLUMN activated_at SET DEFAULT clock_timestamp();

COMMIT;
