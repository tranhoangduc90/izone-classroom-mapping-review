-- Install once in a transaction as owner, using SET LOCAL search_path=<trusted family schema>,pg_catalog,pg_temp.
-- Only the owner may create objects in the trusted schema. No PUBLIC schema on path.
-- No role creation, no grants to the grading API and no updates to grades or Portal.
-- The sole login must be provisioned and independently verified as Duc before use.
CREATE TABLE writing_approval_actor (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  login_oid oid UNIQUE NOT NULL
);
CREATE TABLE writing_review_receipt (
  receipt uuid PRIMARY KEY,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_by oid NOT NULL,
  attempt_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>1),
  snapshot jsonb NOT NULL,
  UNIQUE(attempt_id,revision)
);
REVOKE ALL ON writing_review_receipt,writing_approval_actor FROM PUBLIC;

CREATE FUNCTION writing_review_snapshot(aid uuid,rev integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
WITH src AS (
 SELECT a.id,a.test_slug,a.definition_version,a.erp_course_class_id,a.erp_student_contact_id,
        f.writing_score,f.grading_version,f.task_1_run_id,f.task_2_run_id,p.id AS exam_id,
        CASE a.test_slug WHEN 'term-test-2' THEN ARRAY[1,2]
          WHEN 'term-test-2-k56' THEN ARRAY[1] ELSE ARRAY[2] END AS required,
        a.writing_task_1,a.writing_task_2
 FROM term_test_attempt a JOIN term_test_writing_grading_final f ON f.attempt_id=a.id
 JOIN writing_class_policy p ON p.test_slug=a.test_slug AND p.class_id=a.erp_course_class_id
 WHERE a.id=aid AND p.assigned_at>p.activation_snapshot
   AND NOT EXISTS (SELECT FROM term_test_writing_grading_run z WHERE z.attempt_id=a.id
    AND z.grading_version=rev AND z.task_number NOT IN (1,2))
   AND a.test_slug IN ('term-test-1','term-test-2','term-test-1-k56','term-test-2-k56')
   AND a.erp_student_contact_id IS NOT NULL AND a.definition_version IS NOT NULL AND a.superseded_at IS NULL AND a.writing_submitted_at IS NOT NULL
   AND (a.test_slug LIKE '%-k56' OR to_jsonb(a)->>'writing_scope'='exam')
   AND f.status='ready' AND f.grading_version=1 AND rev>1 AND f.writing_score BETWEEN 0 AND 9
), pairs AS (
 SELECT s.*,r.task_number::int AS task,r.id AS candidate,b.id AS original,
        encode(sha256(convert_to(jsonb_build_array(b.result_json,r.result_json,r.essay_text,
          r.prompt_text,r.prompt_image_url,b.task_score,r.task_score)::text,'UTF8')),'hex') AS fingerprint,
        c.total,CASE WHEN r.task_number=2 THEN 2 ELSE 1 END AS weight
 FROM src s JOIN term_test_writing_grading_run r ON r.attempt_id=s.id AND r.grading_version=rev
 JOIN term_test_writing_grading_run b ON b.attempt_id=s.id AND b.grading_version=1
   AND b.task_number=r.task_number AND b.id=CASE r.task_number WHEN 1 THEN s.task_1_run_id ELSE s.task_2_run_id END
 CROSS JOIN LATERAL (
  SELECT sum((x->>'bandScore')::numeric) AS total FROM jsonb_array_elements(r.result_json->'criteria') x
  HAVING count(*)=4 AND count(DISTINCT x->>'code')=4 AND count(*) FILTER(WHERE
    x->>'code' IN ('CC','LR','GRA',CASE r.task_number WHEN 1 THEN 'TA' ELSE 'TR' END)
    AND jsonb_typeof(x->'bandScore')='number' AND (x->>'bandScore')::numeric BETWEEN 0 AND 9
    AND mod((x->>'bandScore')::numeric*2,1)=0)=4
 ) c
 WHERE b.status='complete' AND r.status='complete'
   AND b.result_json->'policy'=r.result_json->'policy'
   AND b.result_json#>>'{policy,version}'='term-final-half-v2'
   AND b.result_json#>>'{policy,examId}'=s.exam_id::text
   AND r.essay_text=b.essay_text AND r.essay_text=CASE r.task_number WHEN 1 THEN s.writing_task_1 ELSE s.writing_task_2 END
   AND r.essay_text ~ '[^[:space:]]' AND r.prompt_text=b.prompt_text
   AND r.prompt_image_url IS NOT DISTINCT FROM b.prompt_image_url
   AND jsonb_typeof(r.result_json->'halfSum')='number' AND jsonb_typeof(r.result_json->'taskScore')='number'
   AND jsonb_typeof(r.result_json->'rawMean')='number' AND (r.result_json->>'rawMean')::numeric=c.total/4
   AND (r.result_json->>'halfSum')::numeric=2*c.total
   AND (r.result_json->>'taskScore')::numeric=r.task_score AND r.task_score=floor(c.total/2)/2
)
SELECT jsonb_build_object('attempt',id,'slug',test_slug,'definition',definition_version,
  'class',erp_course_class_id,'student',erp_student_contact_id,'exam',exam_id,
  'from',writing_score,'revision',rev,'to',round(sum(total*weight)/(2*sum(weight)))/2,
  'tasks',jsonb_agg(jsonb_build_array(task,original,candidate,fingerprint) ORDER BY task))
FROM pairs GROUP BY id,test_slug,definition_version,erp_course_class_id,erp_student_contact_id,
  exam_id,writing_score,required
HAVING array_agg(task ORDER BY task)=required AND cardinality(required)=(
 SELECT count(*) FROM term_test_writing_grading_run q WHERE q.attempt_id=aid AND q.grading_version=rev)
$$;

CREATE FUNCTION writing_review_approve(aid uuid,rev integer,expected jsonb,ref uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE actor oid; actual jsonb;
BEGIN
 SELECT r.oid INTO STRICT actor FROM pg_catalog.pg_roles r JOIN writing_approval_actor a ON a.login_oid=r.oid
 WHERE r.rolname=session_user AND r.rolname='writing_duc_approver' AND r.rolcanlogin AND NOT r.rolsuper;
 actual:=writing_review_snapshot(aid,rev);
 IF actual IS NULL OR actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'WRITING_REVIEW_CHANGED'; END IF;
 INSERT INTO writing_review_receipt(receipt,approved_by,attempt_id,revision,snapshot)
 VALUES(ref,actor,aid,rev,actual);
 RETURN ref;
END $$;

CREATE FUNCTION writing_review_verified(aid uuid,rev integer,ref uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
 SELECT snapshot FROM writing_review_receipt r JOIN writing_approval_actor a ON a.login_oid=r.approved_by
 WHERE r.receipt=ref AND r.attempt_id=aid AND r.revision=rev
 AND r.snapshot=writing_review_snapshot(aid,rev)
$$;
REVOKE ALL ON FUNCTION writing_review_snapshot(uuid,integer),writing_review_approve(uuid,integer,jsonb,uuid),
 writing_review_verified(uuid,integer,uuid) FROM PUBLIC;
