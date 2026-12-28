BEGIN;
CREATE ROLE writing_duc_approver LOGIN;
CREATE ROLE other_reviewer;
CREATE SCHEMA demo;
SET LOCAL search_path=demo,pg_catalog,pg_temp;
CREATE TABLE term_test_attempt AS SELECT gen_random_uuid() id,'term-test-2' test_slug,1 definition_version,11 erp_course_class_id,23 erp_student_contact_id, 'A' writing_task_1,'B' writing_task_2, null::timestamp superseded_at,now() writing_submitted_at,'exam' writing_scope;
CREATE TABLE writing_class_policy AS SELECT 3 id, test_slug,11 class_id, now() assigned_at,now()-interval '1 hour' activation_snapshot FROM term_test_attempt;
CREATE TABLE term_test_writing_grading_run AS SELECT gen_random_uuid() id,a.id attempt_id,n::smallint task_number,v grading_version,'complete' status,case n when 1 then 'A' else 'B' end essay_text,'prompt' prompt_text,null::text prompt_image_url,
 6::numeric task_score,jsonb_build_object('policy',jsonb_build_object('examId',3,'version','term-final-half-v2'),'rawMean',6.25,'taskScore',6,'halfSum',48,'criteria',(select jsonb_agg(jsonb_build_object('code',code,'bandScore',6)) from unnest(array[case n when 1 then 'TA' else 'TR' end,'CC','LR','GRA']) code)) result_json
 FROM term_test_attempt a CROSS JOIN generate_series(1,2) n CROSS JOIN generate_series(1,2) v;
UPDATE term_test_writing_grading_run SET result_json=jsonb_set(jsonb_set(result_json,'{criteria,0,bandScore}','7'),'{halfSum}','50') WHERE grading_version=2;
ALTER TABLE term_test_writing_grading_run ADD COLUMN word_count int DEFAULT 1;
UPDATE term_test_writing_grading_run SET result_json=jsonb_set(jsonb_set(result_json,'{rawMean}','6'),'{policy,required}','[1,2]') WHERE grading_version=1;
CREATE TABLE term_test_writing_grading_final(attempt_id uuid primary key,grading_version int,task_1_run_id uuid,task_2_run_id uuid,task_1_score numeric,task_2_score numeric,writing_score numeric,status text,ready_at timestamptz,updated_at timestamptz);
INSERT INTO term_test_writing_grading_final(attempt_id,grading_version,status) SELECT id,1,'waiting' FROM term_test_attempt;
\ir writing-review.sql
\ir writing-first-confirm.sql
INSERT INTO writing_approval_actor(login_oid) SELECT oid FROM pg_roles WHERE rolname='writing_duc_approver';
GRANT USAGE ON SCHEMA demo TO writing_duc_approver,other_reviewer;
GRANT EXECUTE ON FUNCTION writing_first_confirm(uuid,jsonb,uuid) TO writing_duc_approver;
UPDATE term_test_writing_grading_run SET result_json=jsonb_set(jsonb_set(jsonb_set(result_json,'{rawMean}','6.25'),'{criteria,0,bandScore}','7'),'{halfSum}','50') WHERE grading_version=1;
UPDATE term_test_writing_grading_run
SET result_json=result_json||jsonb_build_object(
 'taskScore',CASE task_number WHEN 1 THEN 5 ELSE 7.5 END,
 'rawMean',CASE task_number WHEN 1 THEN 5.25 ELSE 7.5 END,
 'halfSum',CASE task_number WHEN 1 THEN 42 ELSE 60 END,
 'criteria',(SELECT jsonb_agg(x||jsonb_build_object('bandScore',
 CASE task_number WHEN 1 THEN CASE WHEN x->>'code'='TA' THEN 6 ELSE 5 END
 ELSE CASE WHEN x->>'code' IN ('TR','CC') THEN 7 ELSE 8 END END))
 FROM jsonb_array_elements(result_json->'criteria') x)),
 task_score=CASE task_number WHEN 1 THEN 5 ELSE 7.5 END
WHERE grading_version=1;
CREATE TABLE test_case AS SELECT id,writing_first_snapshot(id) snap,gen_random_uuid() ref FROM term_test_attempt;
GRANT SELECT ON test_case TO writing_duc_approver,other_reviewer;
SAVEPOINT mixed;
DO $$
DECLARE aid uuid; n int; proposal jsonb; bad jsonb; snap jsonb;
BEGIN
 SELECT id INTO STRICT aid FROM term_test_attempt;
 FOR n IN 1..2 LOOP
  BEGIN
   UPDATE term_test_attempt SET writing_task_1=CASE WHEN n=1 THEN '' ELSE writing_task_1 END,
    writing_task_2=CASE WHEN n=2 THEN '' ELSE writing_task_2 END;
   UPDATE term_test_writing_grading_run SET essay_text='',word_count=0,task_score=0,
    result_json=jsonb_build_object('policy',result_json->'policy','taskNumber',n,'taskScore',0,
    'criteria','[]'::jsonb,'halfSum',0,'gradingMethod','blank_rule','ruleVersion','blank-writing-v1',
    'reasonCode','BLANK_SUBMISSION','source',jsonb_build_object('attemptId',aid,'taskNumber',n,
    'submittedAt',to_char(date_trunc('milliseconds',now()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
    WHERE task_number=n AND grading_version=1 RETURNING result_json INTO STRICT proposal;
   snap:=writing_first_snapshot(aid);
   IF (snap->>'writing')::numeric IS DISTINCT FROM (CASE n WHEN 1 THEN 5 ELSE 2 END)
    OR (snap#>>ARRAY['tasks',n::text,'held']) IS DISTINCT FROM 'false'
    THEN RAISE EXCEPTION 'MIXED TASK %',n; END IF;
   FOREACH bad IN ARRAY ARRAY[proposal-'source',proposal-'ruleVersion',proposal-'reasonCode',
    proposal-'gradingMethod',proposal-'criteria',proposal-'halfSum',proposal||'{"taskScore":6}'::jsonb,
    jsonb_set(proposal,'{source,attemptId}',to_jsonb(gen_random_uuid())),
    jsonb_set(proposal,'{source,taskNumber}',to_jsonb(3-n)),
    jsonb_set(proposal,'{source,submittedAt}','"2000-01-01T00:00:00.000Z"')] LOOP
    UPDATE term_test_writing_grading_run SET result_json=bad WHERE task_number=n AND grading_version=1;
    IF writing_first_snapshot(aid) IS NOT NULL THEN RAISE EXCEPTION 'INVALID BLANK'; END IF;
   END LOOP;
   UPDATE term_test_writing_grading_run SET result_json=proposal WHERE task_number=n AND grading_version=1;
   UPDATE term_test_attempt SET writing_task_1=CASE WHEN n=1 THEN NULL ELSE writing_task_1 END,
    writing_task_2=CASE WHEN n=2 THEN NULL ELSE writing_task_2 END;
   IF writing_first_snapshot(aid) IS NOT NULL THEN RAISE EXCEPTION 'MISSING ESSAY'; END IF;
   RAISE SQLSTATE 'Z9901';
  EXCEPTION WHEN SQLSTATE 'Z9901' THEN RAISE NOTICE 'PASS_MIXED %',n;
  END;
 END LOOP;
END $$;
ROLLBACK TO mixed;
DO $$BEGIN IF (SELECT snap FROM test_case) IS NULL THEN RAISE EXCEPTION 'EMPTY';END IF;END$$;
SET LOCAL ROLE other_reviewer;
DO $$BEGIN PERFORM writing_first_confirm(id,snap,ref) FROM test_case;RAISE EXCEPTION 'WRONG ROLE';EXCEPTION WHEN insufficient_privilege THEN NULL;END$$;
RESET ROLE;
SET LOCAL ROLE writing_duc_approver;
DO $$BEGIN PERFORM writing_first_confirm(id,snap,ref) FROM test_case;RAISE EXCEPTION 'ROLE SWITCH';EXCEPTION WHEN no_data_found THEN NULL;END$$;
RESET ROLE;
UPDATE term_test_writing_grading_run SET result_json=result_json||'{"report":"changed"}' WHERE grading_version=1;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
DO $$BEGIN PERFORM writing_first_confirm(id,snap,ref) FROM test_case;RAISE EXCEPTION 'CHANGED ACCEPTED';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'FIRST_REVIEW_CHANGED' THEN RAISE;END IF;END$$;
RESET SESSION AUTHORIZATION;
UPDATE term_test_writing_grading_run SET result_json=result_json-'report' WHERE grading_version=1;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
RESET SESSION AUTHORIZATION;
ALTER TABLE term_test_writing_grading_final ADD CONSTRAINT simulated_failure CHECK(status<>'ready');
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
DO $$BEGIN PERFORM writing_first_confirm(id,snap,ref) FROM test_case;RAISE EXCEPTION 'FAILED TO INTERRUPT';EXCEPTION WHEN check_violation THEN NULL;END$$;
RESET SESSION AUTHORIZATION;
DO $$BEGIN IF EXISTS(SELECT FROM writing_first_receipt) OR EXISTS(SELECT FROM term_test_writing_grading_final WHERE status<>'waiting') THEN RAISE EXCEPTION 'PARTIAL'; END IF; END$$;
ALTER TABLE term_test_writing_grading_final DROP CONSTRAINT simulated_failure;
SET LOCAL SESSION AUTHORIZATION writing_duc_approver;
SELECT writing_first_confirm(id,snap,ref)=ref ok FROM test_case;
DO $$BEGIN PERFORM writing_first_confirm(id,snap,ref) FROM test_case;RAISE EXCEPTION 'DUPLICATE';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'FIRST_REVIEW_CHANGED' THEN RAISE;END IF;END$$;
RESET SESSION AUTHORIZATION;
DO $$BEGIN
 IF (SELECT count(*) FROM writing_first_receipt)<>1 OR NOT EXISTS(SELECT FROM term_test_writing_grading_final f JOIN test_case c ON c.id=f.attempt_id JOIN writing_first_receipt r ON r.receipt=c.ref WHERE f.status='ready' AND f.writing_score=7 AND f.task_1_score=5 AND f.task_2_score=7.5 AND r.snapshot=c.snap AND f.task_1_run_id::text=c.snap#>>'{tasks,1,run}' AND f.task_2_run_id::text=c.snap#>>'{tasks,2,run}') THEN RAISE EXCEPTION 'WRONG FINAL';END IF;
END$$;
SELECT 'PASS_FIRST_CONFIRM_term-test-2';
ROLLBACK;
