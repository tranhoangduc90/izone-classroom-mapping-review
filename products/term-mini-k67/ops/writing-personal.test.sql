-- Append to writing-first-confirm.test.sql after granting SELECT on test_case,
-- before its original role checks, inside the same disposable transaction.
SAVEPOINT personal_test;
CREATE SCHEMA mapping;
CREATE TABLE mapping.reviewer_account(email text PRIMARY KEY,google_subject text,status text);
CREATE TABLE mapping.reviewer_session(token_hash bytea PRIMARY KEY,reviewer_email text,google_subject text,
 idle_expires_at timestamptz,absolute_expires_at timestamptz,revoked_at timestamptz);
INSERT INTO mapping.reviewer_account VALUES ('owner@example.invalid','owner','active'),('teacher@example.invalid','teacher','active');
INSERT INTO mapping.reviewer_session
 SELECT sha256(convert_to(n::text,'UTF8')),CASE n WHEN 2 THEN 'teacher@example.invalid' ELSE 'owner@example.invalid' END,
 CASE n WHEN 2 THEN 'teacher' WHEN 3 THEN 'old' ELSE 'owner' END,
 now()+CASE n WHEN 4 THEN '-1 hour' ELSE '1 hour' END::interval,
 now()+CASE n WHEN 5 THEN '-1 hour' ELSE '2 hours' END::interval,
 CASE WHEN n=6 THEN now() END FROM generate_series(1,6) n;
\ir writing-personal.sql
INSERT INTO writing_personal_binding(email,google_subject) VALUES ('owner@example.invalid','owner');
GRANT EXECUTE ON FUNCTION writing_personal_preview(uuid,bytea),writing_personal_confirm(uuid,jsonb,uuid,bytea),
 writing_personal_receipt(uuid,uuid,bytea),writing_personal_published(uuid,bytea) TO writing_duc_approver;
CREATE FUNCTION expect_denied(n int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t test_case; h bytea:=sha256(convert_to(n::text,'UTF8'));
BEGIN
 SELECT * INTO STRICT t FROM test_case;
 BEGIN PERFORM writing_personal_preview(t.id,h); RAISE EXCEPTION 'PREVIEW OPEN'; EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM writing_personal_confirm(t.id,t.snap,t.ref,h); RAISE EXCEPTION 'CONFIRM OPEN'; EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM writing_personal_published(t.id,h); RAISE EXCEPTION 'PUBLISHED OPEN'; EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM writing_personal_receipt(t.id,t.ref,h); RAISE EXCEPTION 'RECEIPT OPEN'; EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
SELECT expect_denied(1);
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
 BEGIN UPDATE writing_personal_binding SET email='other@example.invalid';
 RAISE EXCEPTION 'EMAIL REASSIGNED'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE writing_personal_binding SET google_subject='other';
 RAISE EXCEPTION 'SUBJECT REASSIGNED'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE writing_personal_binding SET binding=gen_random_uuid();
 RAISE EXCEPTION 'BINDING REASSIGNED'; EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
UPDATE writing_personal_binding SET enabled=true;
UPDATE writing_personal_binding SET enabled=false;
UPDATE writing_personal_binding SET enabled=true;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
SELECT expect_denied(n) FROM generate_series(2,7) n;
SELECT expect_denied(NULL);
DO $$
DECLARE t test_case; doc jsonb;
BEGIN
 SELECT * INTO STRICT t FROM test_case;
 BEGIN PERFORM writing_first_confirm(t.id,t.snap,t.ref); RAISE EXCEPTION 'OLD PATH'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 doc:=writing_personal_preview(t.id,sha256('1'));
 BEGIN
   PERFORM writing_personal_confirm(t.id,jsonb_set(t.snap,'{tasks,1,run}',to_jsonb(gen_random_uuid())),t.ref,sha256('1'));
   RAISE EXCEPTION 'WRONG RUN ACCEPTED';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'FIRST_REVIEW_CHANGED' THEN RAISE; END IF; END;
 BEGIN
   PERFORM writing_personal_confirm(t.id,jsonb_set(t.snap,'{tasks,2,fingerprint}',to_jsonb(repeat('0',64))),t.ref,sha256('1'));
   RAISE EXCEPTION 'WRONG FINGERPRINT ACCEPTED';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'FIRST_REVIEW_CHANGED' THEN RAISE; END IF; END;
 IF writing_personal_receipt(t.id,t.ref,sha256('1')) THEN RAISE EXCEPTION 'FALSE RECEIPT'; END IF;

 IF doc->'snapshot' IS DISTINCT FROM t.snap OR jsonb_array_length(doc->'items')<>2
 OR doc#>>'{items,0,essay}' IS DISTINCT FROM 'A' THEN RAISE EXCEPTION 'WRONG PREVIEW'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE mapping.reviewer_account SET status='inactive';
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
SELECT expect_denied(1);
RESET SESSION AUTHORIZATION;
UPDATE mapping.reviewer_account SET status='active';
UPDATE mapping.reviewer_session SET revoked_at=clock_timestamp() WHERE token_hash=sha256('1');
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
SELECT expect_denied(1);
RESET SESSION AUTHORIZATION;
UPDATE mapping.reviewer_session SET revoked_at=NULL WHERE token_hash=sha256('1');
CREATE FUNCTION expire_during_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN UPDATE mapping.reviewer_session SET idle_expires_at=clock_timestamp() WHERE token_hash=sha256('1'); RETURN NEW; END $$;
CREATE TRIGGER expire_test AFTER INSERT ON writing_personal_confirmation FOR EACH ROW EXECUTE FUNCTION expire_during_write();
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
DO $$BEGIN
 PERFORM writing_personal_confirm(id,snap,ref,sha256('1')) FROM test_case;
 RAISE EXCEPTION 'LATE APPROVAL';
EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'WRITING_PERSONAL_SESSION_REQUIRED' THEN RAISE; END IF; END $$;
RESET SESSION AUTHORIZATION;
DO $$BEGIN
 IF EXISTS(SELECT FROM writing_first_receipt) OR EXISTS(SELECT FROM writing_personal_confirmation)
 OR EXISTS(SELECT FROM term_test_writing_grading_final WHERE status='ready') THEN RAISE EXCEPTION 'PARTIAL WRITE'; END IF;
END $$;
DROP TRIGGER expire_test ON writing_personal_confirmation;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
DO $$DECLARE t test_case; h bytea:=sha256('1'); BEGIN
 SELECT * INTO STRICT t FROM test_case;
 IF writing_personal_confirm(t.id,t.snap,t.ref,h) IS DISTINCT FROM t.ref THEN RAISE EXCEPTION 'NOT CONFIRMED';END IF;
 IF writing_personal_published(t.id,h) IS DISTINCT FROM t.ref
 OR writing_personal_published(gen_random_uuid(),h) IS NOT NULL THEN RAISE EXCEPTION 'BAD PUBLISHED RECEIPT'; END IF;
 IF NOT writing_personal_receipt(t.id,t.ref,h) OR writing_personal_receipt(gen_random_uuid(),t.ref,h)
 OR writing_personal_receipt(t.id,gen_random_uuid(),h) THEN RAISE EXCEPTION 'BAD RECEIPT';END IF;
END $$;
RESET SESSION AUTHORIZATION;
DO $$BEGIN
 IF (SELECT count(*) FROM writing_personal_confirmation)<>1 OR NOT EXISTS(
 SELECT FROM term_test_writing_grading_final WHERE status='ready' AND writing_score=7) THEN RAISE EXCEPTION 'BAD PUBLICATION';END IF;
END $$;
UPDATE term_test_writing_grading_final SET writing_score=5;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
DO $$BEGIN
 IF writing_personal_published((SELECT id FROM test_case),sha256('1')) IS NOT NULL THEN RAISE EXCEPTION 'STALE PUBLICATION'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
SELECT 'PASS_PERSONAL_SESSION';
ROLLBACK TO personal_test;
