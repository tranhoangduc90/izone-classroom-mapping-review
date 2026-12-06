BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS classroom_binding_document_delivery
 ON reading_practice.binding(document_id,classroom_delivery_id) WHERE classroom_delivery_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS legacy_binding_document
 ON reading_practice.binding(document_id) WHERE classroom_delivery_id IS NULL;
ALTER TABLE reading_practice.binding DROP CONSTRAINT IF EXISTS binding_document_id_key;
COMMIT;
