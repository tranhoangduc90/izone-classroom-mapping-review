BEGIN;

-- The independent catalog reads this registry only for Docs-linked work units.
GRANT USAGE ON SCHEMA speaking_homework TO speaking_independent_api;
GRANT SELECT ON speaking_homework.doctor_prompt_delivery TO speaking_independent_api;

COMMIT;
