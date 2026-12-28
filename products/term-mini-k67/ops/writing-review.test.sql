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
CREATE TABLE term_test_writing_grading_final AS SELECT a.id attempt_id,1 grading_version,'ready' status,6::numeric writing_score,
 (SELECT id FROM term_test_writing_grading_run WHERE grading_version=1 AND task_number=1) task_1_run_id,
 (SELECT id FROM term_test_writing_grading_run WHERE grading_version=1 AND task_number=2) task_2_run_id FROM term_test_attempt a;
\ir writing-review.sql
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
