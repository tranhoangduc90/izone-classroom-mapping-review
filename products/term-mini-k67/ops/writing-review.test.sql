BEGIN;
CREATE ROLE writing_duc_approver LOGIN;
CREATE ROLE other_reviewer;
CREATE SCHEMA demo;
SET LOCAL search_path=demo,pg_catalog,pg_temp;
CREATE TABLE term_test_attempt AS SELECT gen_random_uuid() id,'term-test-2' test_slug,1 definition_version,11 erp_course_class_id,23 erp_student_contact_id, 'A' writing_task_1,'B' writing_task_2, null::timestamp superseded_at,now() writing_submitted_at,'exam' writing_scope;
CREATE TABLE writing_class_policy AS SELECT 3 id, test_slug,11 class_id, now() assigned_at,now()-interval '1 hour' activation_snapshot FROM term_test_attempt;
CREATE TABLE term_test_writing_grading_run AS SELECT gen_random_uuid() id,a.id attempt_id,n task_number,v grading_version,'complete' status,case n when 1 then 'A' else 'B' end essay_text,'prompt' prompt_text,null::text prompt_image_url,
 6::numeric task_score,jsonb_build_object('policy',jsonb_build_object('examId',3,'version','term-final-half-v2'),'rawMean',6.25,'taskScore',6,'halfSum',48,'criteria',(select jsonb_agg(jsonb_build_object('code',code,'bandScore',6)) from unnest(array[case n when 1 then 'TA' else 'TR' end,'CC','LR','GRA']) code)) result_json
 FROM term_test_attempt a CROSS JOIN generate_series(1,2) n CROSS JOIN generate_series(1,2) v;
UPDATE term_test_writing_grading_run SET result_json=jsonb_set(jsonb_set(result_json,'{criteria,0,bandScore}','7'),'{halfSum}','50') WHERE grading_version=2;
CREATE TABLE term_test_writing_grading_final AS SELECT a.id attempt_id,1 grading_version,'ready' status,6::numeric writing_score,6::numeric task_1_score,6::numeric task_2_score,now() ready_at,now() updated_at,
 (SELECT id FROM term_test_writing_grading_run WHERE grading_version=1 AND task_number=1) task_1_run_id,
 (SELECT id FROM term_test_writing_grading_run WHERE grading_version=1 AND task_number=2) task_2_run_id FROM term_test_attempt a;
CREATE SCHEMA portal_exam;
CREATE TABLE portal_exam.capture_control AS SELECT 1 id,true enabled,true writes_enabled,now()-interval '1 day' cutover_at;
CREATE TABLE portal_exam.source_event(attempt_id uuid,field text,intent jsonb);
CREATE TABLE portal_exam.native_dirty(attempt_id uuid,fields text[],state text);
CREATE TABLE term_test_portal_sync_job(attempt_id uuid,writing_score numeric);
\ir writing-review.sql
\ir writing-review-apply.sql
INSERT INTO writing_approval_actor(login_oid) SELECT oid FROM pg_roles WHERE rolname='writing_duc_approver';
GRANT USAGE ON SCHEMA demo TO writing_duc_approver,other_reviewer;
GRANT EXECUTE ON FUNCTION writing_review_approve(uuid,integer,jsonb,uuid) TO writing_duc_approver;
CREATE TABLE demo_case AS SELECT id,writing_review_snapshot(id,2) snap,gen_random_uuid() ref FROM term_test_attempt;
GRANT SELECT ON demo_case TO writing_duc_approver,other_reviewer;
DO $$ BEGIN
 IF (SELECT snap->>'to' FROM demo_case)::numeric IS DISTINCT FROM 6.5 THEN RAISE EXCEPTION 'ROUND'; END IF;
 IF EXISTS(SELECT FROM demo_case WHERE writing_review_verified(id,2,ref) IS NOT NULL) THEN RAISE EXCEPTION 'EARLY'; END IF;
END $$;
SET LOCAL ROLE other_reviewer;
DO $$ BEGIN
 BEGIN PERFORM writing_review_approve(id,2,snap,ref) FROM demo_case; RAISE EXCEPTION 'OTHER'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO writing_review_receipt SELECT ref,now(),1,id,2,snap FROM demo_case; RAISE EXCEPTION 'FORGE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE writing_duc_approver;
DO $$ BEGIN
 BEGIN PERFORM writing_review_approve(id,2,snap,ref) FROM demo_case; RAISE EXCEPTION 'ROLE'; EXCEPTION WHEN no_data_found THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
DO $$ BEGIN
 BEGIN PERFORM writing_review_approve(id,2,snap||'{"student":9}',ref) FROM demo_case; RAISE EXCEPTION 'WRONG'; EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_CHANGED' THEN RAISE; END IF; END;
 PERFORM writing_review_approve(id,2,snap,ref) FROM demo_case;
 BEGIN PERFORM writing_review_approve(id,2,snap,gen_random_uuid()) FROM demo_case; RAISE EXCEPTION 'REPLAY'; EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;
DO $$ DECLARE c record; BEGIN
 SELECT * INTO STRICT c FROM demo_case;
 IF writing_review_verified(c.id,2,c.ref) IS DISTINCT FROM c.snap THEN RAISE EXCEPTION 'VERIFY'; END IF;
 IF writing_review_verified(gen_random_uuid(),2,c.ref) IS NOT NULL OR writing_review_verified(c.id,3,c.ref) IS NOT NULL OR writing_review_verified(c.id,2,gen_random_uuid()) IS NOT NULL THEN RAISE EXCEPTION 'OTHER_CASE'; END IF;
 UPDATE writing_review_receipt SET revision=3 WHERE receipt=c.ref;
 IF writing_review_verified(c.id,2,c.ref) IS NOT NULL THEN RAISE EXCEPTION 'OTHER_CASE'; END IF;
 UPDATE writing_review_receipt SET revision=2 WHERE receipt=c.ref;
 UPDATE term_test_attempt SET writing_scope='retake';
 IF writing_review_verified(c.id,2,c.ref) IS NOT NULL THEN RAISE EXCEPTION 'RETAKE'; END IF;
 UPDATE term_test_attempt SET writing_scope='exam';
 UPDATE term_test_writing_grading_run SET result_json=result_json||'{"report":"changed"}' WHERE grading_version=2;
 IF writing_review_verified(c.id,2,c.ref) IS NOT NULL THEN RAISE EXCEPTION 'CHANGED'; END IF;
 IF (SELECT writing_score FROM term_test_writing_grading_final)<>6 THEN RAISE EXCEPTION 'MUTATED'; END IF;
END $$;
UPDATE term_test_writing_grading_run SET result_json=result_json-'report' WHERE grading_version=2;
SAVEPOINT check_apply;
CREATE FUNCTION capture_test() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.writing_score IS DISTINCT FROM NEW.writing_score THEN
   INSERT INTO portal_exam.native_dirty VALUES(NEW.attempt_id,ARRAY['writing'],'pending');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_test AFTER UPDATE OF writing_score ON term_test_writing_grading_final FOR EACH ROW EXECUTE FUNCTION capture_test();
DO $$ DECLARE c record; BEGIN
 SELECT * INTO STRICT c FROM demo_case;
 BEGIN
   UPDATE portal_exam.capture_control SET writes_enabled=false;
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'DISABLED';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_NOT_READY' THEN RAISE; END IF; END;
 BEGIN
   UPDATE portal_exam.capture_control SET cutover_at=now()+interval '1 second';
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'HISTORICAL';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_NOT_READY' THEN RAISE; END IF; END;
 BEGIN
   INSERT INTO portal_exam.source_event VALUES(c.id,'writing','{}');
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'DUP_EVENT';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_RECONCILE' THEN RAISE; END IF; END;
 BEGIN
   INSERT INTO portal_exam.source_event VALUES(gen_random_uuid(),'writing','{"testSlug":"term-test-2","classId":"11","studentId":"23"}');
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'DUP_TARGET';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_RECONCILE' THEN RAISE; END IF; END;
 BEGIN
   INSERT INTO portal_exam.native_dirty VALUES(c.id,ARRAY['writing'],'pending');
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'CAPTURE_PENDING';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_RECONCILE' THEN RAISE; END IF; END;
 BEGIN
   INSERT INTO portal_exam.native_dirty VALUES(c.id,ARRAY['reading'],'blocked');
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'OTHER_BLOCKED';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_RECONCILE' THEN RAISE; END IF; END;
 BEGIN
   INSERT INTO term_test_portal_sync_job VALUES(c.id,6);
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'OTHER_QUEUE';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_RECONCILE' THEN RAISE; END IF; END;
 ALTER TABLE term_test_writing_grading_final DISABLE TRIGGER capture_test;
 BEGIN
   PERFORM writing_review_apply(c.id,2,c.ref); RAISE EXCEPTION 'NO_CAPTURE';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_PORTAL_CAPTURE_MISSING' THEN RAISE; END IF; END;
 ALTER TABLE term_test_writing_grading_final ENABLE TRIGGER capture_test;
 IF EXISTS(SELECT FROM writing_review_application) OR EXISTS(SELECT FROM term_test_writing_grading_final WHERE grading_version<>1 OR writing_score<>6)
 THEN RAISE EXCEPTION 'UNSAFE_CHANGE'; END IF;
END $$;
SELECT 'PASS_HOLD';
INSERT INTO portal_exam.source_event SELECT id,'reading','{}' FROM demo_case;
DO $$ DECLARE c record; BEGIN
 SELECT * INTO STRICT c FROM demo_case;
 BEGIN
   UPDATE term_test_writing_grading_final SET writing_review_receipt_id=c.ref;
   RAISE EXCEPTION 'FORGED';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_NOT_AUTHORIZED' THEN RAISE; END IF; END;
 BEGIN
   UPDATE term_test_writing_grading_final SET writing_score=8;
   RAISE EXCEPTION 'UNAPPROVED';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_RECEIPT_REQUIRED' THEN RAISE; END IF; END;
 BEGIN
   PERFORM writing_review_apply(c.id,2,gen_random_uuid());
   RAISE EXCEPTION 'WRONG_RECEIPT';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_UNVERIFIED' THEN RAISE; END IF; END;
 BEGIN
   UPDATE term_test_attempt SET erp_student_contact_id=99;
   PERFORM writing_review_apply(c.id,2,c.ref);
   RAISE EXCEPTION 'CHANGED_STUDENT';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_UNVERIFIED' THEN RAISE; END IF; END;
 BEGIN
   INSERT INTO term_test_writing_grading_run SELECT gen_random_uuid(),attempt_id,task_number,3,status,essay_text,prompt_text,prompt_image_url,task_score,result_json FROM term_test_writing_grading_run WHERE grading_version=2;
   INSERT INTO writing_review_receipt(receipt,approved_by,attempt_id,revision,snapshot)
    SELECT gen_random_uuid(),login_oid,c.id,3,writing_review_snapshot(c.id,3) FROM writing_approval_actor;
   PERFORM writing_review_apply(c.id,2,c.ref);
   RAISE EXCEPTION 'COMPETING';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_AMBIGUOUS' THEN RAISE; END IF; END;
 PERFORM writing_review_apply(c.id,2,c.ref);
 PERFORM writing_review_apply(c.id,2,c.ref);
 IF NOT EXISTS (SELECT FROM writing_review_application x JOIN term_test_writing_grading_final f USING(attempt_id)
  WHERE x.receipt=c.ref AND x.original->>'grading_version'='1' AND x.replacement=to_jsonb(f)
  AND f.writing_score=6.5 AND f.grading_version=2 AND f.writing_review_receipt_id=c.ref
  AND (x.original->>'ready_at')::timestamptz=f.ready_at
  AND f.task_1_run_id=(c.snap#>>'{tasks,0,2}')::uuid AND f.task_2_run_id=(c.snap#>>'{tasks,1,2}')::uuid)
 THEN RAISE EXCEPTION 'WRONG_SELECTION'; END IF;
 BEGIN
   UPDATE term_test_writing_grading_final SET writing_score=6;
   RAISE EXCEPTION 'LATE_FINAL';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_LOCKED' THEN RAISE; END IF; END;
 BEGIN
   UPDATE term_test_writing_grading_run SET result_json='{}' WHERE grading_version=2;
   RAISE EXCEPTION 'LATE_REPORT';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WRITING_REVIEW_RUN_LOCKED' THEN RAISE; END IF; END;
END $$;
ROLLBACK TO check_apply;
DO $$ BEGIN
 IF EXISTS(SELECT FROM writing_review_application) OR NOT EXISTS (SELECT FROM term_test_writing_grading_final WHERE writing_score=6 AND grading_version=1)
 THEN RAISE EXCEPTION 'ROLLBACK_FAILED'; END IF;
END $$;
SELECT 'PASS_APPLICATION';
DO $$ DECLARE c record; BEGIN
 SELECT * INTO STRICT c FROM demo_case;
 IF writing_review_verified(c.id,2,c.ref) IS NULL THEN RAISE EXCEPTION 'RESTORE'; END IF;
 UPDATE writing_class_policy SET activation_snapshot=assigned_at;
 IF writing_review_verified(c.id,2,c.ref) IS NOT NULL THEN RAISE EXCEPTION 'CUTOFF'; END IF;
 UPDATE writing_class_policy SET activation_snapshot=assigned_at-interval '1 second';
 UPDATE term_test_writing_grading_run SET result_json=jsonb_set(result_json,'{criteria,1,code}','"GRA"') WHERE grading_version=2;
 IF writing_review_snapshot(c.id,2) IS NOT NULL THEN RAISE EXCEPTION 'DUPLICATE'; END IF;
END $$;
SELECT 'PASS_RECEIPT' AS result;
ROLLBACK;
