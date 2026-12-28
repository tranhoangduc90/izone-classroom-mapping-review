-- Lab only, install after writing-review.sql in the same trusted schema.
-- For first publication only. A verified personal login must be provisioned separately.
CREATE TABLE writing_first_receipt(
 receipt uuid PRIMARY KEY, attempt_id uuid UNIQUE NOT NULL,
 approved_by oid NOT NULL, approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 snapshot jsonb NOT NULL
);
REVOKE ALL ON writing_first_receipt FROM PUBLIC;

CREATE FUNCTION writing_first_snapshot(aid uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
WITH eligible AS (
 SELECT a.id,a.test_slug,a.definition_version,a.erp_course_class_id,a.erp_student_contact_id,
 p.id exam_id, a.writing_submitted_at,a.writing_task_1,a.writing_task_2,
 CASE a.test_slug WHEN 'term-test-2' THEN ARRAY[1,2] WHEN 'term-test-2-k56' THEN ARRAY[1] ELSE ARRAY[2] END required
 FROM term_test_attempt a JOIN writing_class_policy p
 ON p.class_id=a.erp_course_class_id AND p.test_slug=a.test_slug
 WHERE a.id=aid AND p.assigned_at>p.activation_snapshot
 AND a.test_slug IN ('term-test-1','term-test-2','term-test-1-k56','term-test-2-k56')
 AND a.superseded_at IS NULL AND a.writing_submitted_at IS NOT NULL
 AND a.erp_student_contact_id IS NOT NULL AND a.definition_version IS NOT NULL
 AND (a.test_slug LIKE '%-k56' OR to_jsonb(a)->>'writing_scope'='exam')
 AND NOT EXISTS(SELECT FROM term_test_writing_grading_final WHERE attempt_id=aid AND status IS DISTINCT FROM 'waiting')
), checked AS (
 SELECT a.*,r.task_number AS n,r.id run_id,r.task_score, c.total,
 r.word_count < CASE r.task_number WHEN 1 THEN 75 ELSE 125 END AND
 (c.high>=6 OR r.task_score>=6) held,
 encode(sha256(convert_to(jsonb_build_array(r.id,r.essay_text,r.prompt_text,r.prompt_image_url,
 r.word_count,r.task_score,r.result_json)::text,'UTF8')),'hex') fingerprint
 FROM eligible a JOIN term_test_writing_grading_run r ON r.attempt_id=a.id AND r.grading_version=1
 CROSS JOIN LATERAL (
 SELECT sum((x->>'bandScore')::numeric) total,max((x->>'bandScore')::numeric) high
 FROM jsonb_array_elements(r.result_json->'criteria') x
 HAVING count(*)=4 AND count(DISTINCT x->>'code')=4 AND count(*) FILTER(WHERE
 x->>'code' IN ('CC','LR','GRA',CASE r.task_number WHEN 1 THEN 'TA' ELSE 'TR' END)
 AND jsonb_typeof(x->'bandScore')='number' AND (x->>'bandScore')::numeric BETWEEN 0 AND 9
 AND mod((x->>'bandScore')::numeric*2,1)=0)=4
 UNION ALL
 SELECT 0::numeric,0::numeric
 WHERE a.test_slug='term-test-2' AND r.word_count=0 AND r.essay_text=''
 AND r.task_score=0 AND r.result_json->'criteria'='[]'::jsonb
 AND r.result_json->'taskNumber'=to_jsonb(r.task_number)
 AND r.result_json->>'gradingMethod'='blank_rule'
 AND r.result_json->>'ruleVersion'='blank-writing-v1'
 AND r.result_json->>'reasonCode'='BLANK_SUBMISSION'
 AND r.result_json#>'{source,taskNumber}'=to_jsonb(r.task_number)
 AND r.result_json#>>'{source,attemptId}'=a.id::text
 AND r.result_json#>>'{source,submittedAt}'=
 to_char(a.writing_submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 AND NOT (r.result_json ? 'rawMean')
 ) c
 WHERE r.status='complete' AND r.result_json#>>'{policy,version}'='term-final-half-v2'
 AND r.result_json#>>'{policy,examId}'=a.exam_id::text
 AND CASE WHEN a.test_slug LIKE '%-k56' THEN
 r.result_json#>>'{policy,slug}'=a.test_slug AND r.result_json#>>'{policy,task}'=r.task_number::text
 ELSE r.result_json#>'{policy,required}'=to_jsonb(a.required) END
 AND r.essay_text=CASE r.task_number WHEN 1 THEN a.writing_task_1 ELSE a.writing_task_2 END
 AND ((r.word_count>0 AND r.essay_text ~ '[^[:space:]]'
 AND r.result_json->>'gradingMethod' IS DISTINCT FROM 'blank_rule'
 AND r.result_json->'rawMean'=to_jsonb(c.total/4))
 OR (r.word_count=0 AND r.result_json->'criteria'='[]'::jsonb))
 AND r.result_json->'halfSum'=to_jsonb(c.total*2)
 AND r.result_json->'taskScore'=to_jsonb(r.task_score) AND r.task_score=floor(c.total/2)/2
)
SELECT jsonb_build_object('attempt',id,'slug',test_slug,'definition',definition_version,
 'class',erp_course_class_id,'student',erp_student_contact_id,'exam',exam_id,
 'tasks',jsonb_object_agg(n,jsonb_build_object('run',run_id,'score',task_score,'held',held,'fingerprint',fingerprint)),
 'writing',round(sum(total*n)/(2*sum(n)))/2)
FROM checked GROUP BY id,test_slug,definition_version,erp_course_class_id,erp_student_contact_id,exam_id,required
HAVING bool_or(held) AND array_agg(n::integer ORDER BY n)=required AND cardinality(required)=(
 SELECT count(*) FROM term_test_writing_grading_run WHERE attempt_id=aid AND grading_version=1)
$$;

CREATE FUNCTION writing_first_confirm(aid uuid,expected jsonb,ref uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE actor oid; actual jsonb;
BEGIN
 SELECT r.oid INTO STRICT actor FROM pg_catalog.pg_roles r JOIN writing_approval_actor a ON a.login_oid=r.oid
 WHERE r.rolname=session_user AND r.rolname='writing_duc_approver' AND r.rolcanlogin AND NOT r.rolsuper;
 PERFORM 1 FROM term_test_attempt WHERE id=aid FOR UPDATE;
 PERFORM 1 FROM writing_class_policy p JOIN term_test_attempt a ON a.id=aid
 AND a.test_slug=p.test_slug AND a.erp_course_class_id=p.class_id FOR SHARE OF p;
 PERFORM 1 FROM term_test_writing_grading_run WHERE attempt_id=aid AND grading_version=1 ORDER BY task_number FOR UPDATE;
 PERFORM 1 FROM term_test_writing_grading_final WHERE attempt_id=aid FOR UPDATE;
 actual:=writing_first_snapshot(aid);
 IF actual IS NULL OR actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'FIRST_REVIEW_CHANGED'; END IF;
 INSERT INTO writing_first_receipt(receipt,attempt_id,approved_by,snapshot) VALUES(ref,aid,actor,actual);
 INSERT INTO term_test_writing_grading_final AS f(attempt_id,grading_version,task_1_run_id,task_2_run_id,
 task_1_score,task_2_score,writing_score,status,ready_at,updated_at)
 VALUES(aid,1,(actual#>>'{tasks,1,run}')::uuid,(actual#>>'{tasks,2,run}')::uuid,
 (actual#>>'{tasks,1,score}')::numeric,(actual#>>'{tasks,2,score}')::numeric,
 (actual->>'writing')::numeric,'ready',now(),now())
 ON CONFLICT(attempt_id) DO UPDATE SET task_1_run_id=excluded.task_1_run_id,task_2_run_id=excluded.task_2_run_id,
 task_1_score=excluded.task_1_score,task_2_score=excluded.task_2_score,writing_score=excluded.writing_score,
 status='ready',ready_at=now(),updated_at=now() WHERE f.status='waiting' AND f.grading_version=1;
 IF NOT FOUND THEN RAISE EXCEPTION 'FIRST_REVIEW_CONFLICT'; END IF;
 RETURN ref;
END $$;
REVOKE ALL ON FUNCTION writing_first_snapshot(uuid),writing_first_confirm(uuid,jsonb,uuid) FROM PUBLIC;
