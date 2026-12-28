-- Owner only. Separate installation after writing-review.sql in the same trusted schema.
-- Pilot in isolation. An update of the final may queue Portal delivery on a real system.
CREATE TABLE writing_review_application (
  attempt_id uuid PRIMARY KEY,
  receipt uuid UNIQUE NOT NULL REFERENCES writing_review_receipt(receipt),
  original jsonb NOT NULL,
  replacement jsonb NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON writing_review_application FROM PUBLIC;
ALTER TABLE term_test_writing_grading_final ADD COLUMN writing_review_receipt_id uuid
 REFERENCES writing_review_application(receipt);

-- Serialize issuance with application; an operator must resolve any competing receipt.
CREATE FUNCTION writing_review_serialize() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
 PERFORM 1 FROM term_test_attempt WHERE id=NEW.attempt_id FOR UPDATE;
 IF EXISTS(SELECT FROM writing_review_application WHERE attempt_id=NEW.attempt_id)
    OR NEW.snapshot IS DISTINCT FROM writing_review_snapshot(NEW.attempt_id,NEW.revision) THEN
    RAISE EXCEPTION 'WRITING_REVIEW_CHANGED';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER serialize_writing_receipt BEFORE INSERT ON writing_review_receipt
FOR EACH ROW EXECUTE FUNCTION writing_review_serialize();
REVOKE ALL ON FUNCTION writing_review_serialize() FROM PUBLIC;

CREATE FUNCTION writing_review_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.writing_review_receipt_id IS NOT NULL THEN
   IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'WRITING_REVIEW_LOCKED'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.writing_review_receipt_id IS NOT NULL THEN
   IF TG_OP<>'UPDATE' OR NOT EXISTS (
     SELECT FROM writing_review_application x WHERE x.receipt=NEW.writing_review_receipt_id
     AND x.attempt_id=NEW.attempt_id AND x.original=to_jsonb(OLD)
     AND x.replacement=to_jsonb(NEW)
   ) THEN RAISE EXCEPTION 'WRITING_REVIEW_NOT_AUTHORIZED'; END IF;
 ELSIF TG_OP='UPDATE' AND OLD.status='ready' AND OLD.grading_version=1
   AND ROW(NEW.attempt_id,NEW.grading_version,NEW.status,NEW.task_1_run_id,NEW.task_2_run_id,
           NEW.task_1_score,NEW.task_2_score,NEW.writing_score,NEW.ready_at)
       IS DISTINCT FROM
       ROW(OLD.attempt_id,OLD.grading_version,OLD.status,OLD.task_1_run_id,OLD.task_2_run_id,
           OLD.task_1_score,OLD.task_2_score,OLD.writing_score,OLD.ready_at)
   AND EXISTS (SELECT FROM term_test_writing_grading_run r WHERE r.attempt_id=OLD.attempt_id
     AND r.grading_version=1 AND r.result_json#>>'{policy,version}'='term-final-half-v2')
 THEN RAISE EXCEPTION 'WRITING_REVIEW_RECEIPT_REQUIRED';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER guard_writing_review BEFORE INSERT OR UPDATE ON term_test_writing_grading_final
FOR EACH ROW EXECUTE FUNCTION writing_review_guard();

-- Keep the approved report and the evidence reviewed by Duc stable after selection.
CREATE FUNCTION writing_review_freeze_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
 IF EXISTS (SELECT FROM writing_review_application x WHERE x.attempt_id=OLD.attempt_id
    AND OLD.grading_version IN (1,(x.replacement->>'grading_version')::integer))
    AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'WRITING_REVIEW_RUN_LOCKED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_review_run BEFORE UPDATE ON term_test_writing_grading_run
FOR EACH ROW EXECUTE FUNCTION writing_review_freeze_run();
REVOKE ALL ON FUNCTION writing_review_freeze_run() FROM PUBLIC;

CREATE FUNCTION writing_review_apply(aid uuid,rev integer,ref uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE prev term_test_writing_grading_final%ROWTYPE; nxt term_test_writing_grading_final%ROWTYPE;
        approved jsonb; found_ref uuid;
BEGIN
 IF ref IS NULL OR rev IS NULL OR rev<=1 THEN RAISE EXCEPTION 'WRITING_REVIEW_INVALID'; END IF;
 PERFORM 1 FROM term_test_attempt WHERE id=aid FOR UPDATE;
 SELECT * INTO STRICT prev FROM term_test_writing_grading_final WHERE attempt_id=aid FOR UPDATE;
 SELECT receipt INTO found_ref FROM writing_review_application WHERE attempt_id=aid;
 IF FOUND THEN
   IF ref=found_ref AND prev.grading_version=rev AND prev.writing_review_receipt_id=ref
      AND EXISTS(SELECT FROM writing_review_application WHERE receipt=ref AND replacement=to_jsonb(prev))
   THEN RETURN ref; END IF;
   RAISE EXCEPTION 'WRITING_REVIEW_ALREADY_SELECTED';
 END IF;
 PERFORM 1 FROM term_test_writing_grading_run WHERE attempt_id=aid AND grading_version IN (1,rev)
   ORDER BY id FOR UPDATE;
 PERFORM 1 FROM writing_approval_actor FOR SHARE;
 PERFORM 1 FROM writing_review_receipt WHERE attempt_id=aid FOR SHARE;
 IF (SELECT count(*) FROM writing_review_receipt WHERE attempt_id=aid)<>1 THEN
   RAISE EXCEPTION 'WRITING_REVIEW_AMBIGUOUS';
 END IF;
 approved:=writing_review_verified(aid,rev,ref);
 IF approved IS NULL OR prev.ready_at IS NULL THEN RAISE EXCEPTION 'WRITING_REVIEW_UNVERIFIED'; END IF;
 nxt:=prev;
 nxt.grading_version:=rev;
 nxt.writing_score:=(approved->>'to')::numeric;
 nxt.writing_review_receipt_id:=ref;
 nxt.updated_at:=clock_timestamp();
 SELECT id,task_score INTO nxt.task_1_run_id,nxt.task_1_score FROM term_test_writing_grading_run
 WHERE attempt_id=aid AND grading_version=rev AND task_number=1;
 SELECT id,task_score INTO nxt.task_2_run_id,nxt.task_2_score FROM term_test_writing_grading_run
 WHERE attempt_id=aid AND grading_version=rev AND task_number=2;
 INSERT INTO writing_review_application(attempt_id,receipt,original,replacement)
 VALUES(aid,ref,to_jsonb(prev),to_jsonb(nxt));
 UPDATE term_test_writing_grading_final SET grading_version=nxt.grading_version,
   task_1_run_id=nxt.task_1_run_id,task_2_run_id=nxt.task_2_run_id,
   task_1_score=nxt.task_1_score,task_2_score=nxt.task_2_score,
   writing_score=nxt.writing_score,updated_at=nxt.updated_at,writing_review_receipt_id=ref
 WHERE attempt_id=aid;
 IF NOT FOUND THEN RAISE EXCEPTION 'WRITING_REVIEW_NOT_APPLIED'; END IF;
 RETURN ref;
END $$;
REVOKE ALL ON FUNCTION writing_review_guard(),writing_review_apply(uuid,integer,uuid) FROM PUBLIC;
