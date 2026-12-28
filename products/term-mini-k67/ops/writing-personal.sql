-- Lab only. Apply after writing-first-confirm.sql in one owner transaction,
-- with a trusted family schema first, then pg_catalog,pg_temp. No live grants.
-- The owner binds one independently verified account outside this script.
-- Supply only the authenticated server session digest, never a request-body identity.
CREATE TABLE writing_personal_binding (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 binding uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 email text NOT NULL CHECK (btrim(email)<>''),
 google_subject text NOT NULL CHECK (btrim(google_subject)<>''),
 enabled boolean NOT NULL DEFAULT false
);
-- Revocation is an enabled change. Never relabel the identity on historical receipts.
CREATE FUNCTION writing_binding_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF (NEW.binding,NEW.email,NEW.google_subject) IS DISTINCT FROM
    (OLD.binding,OLD.email,OLD.google_subject) THEN
   RAISE EXCEPTION 'WRITING_PERSONAL_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER writing_binding_identity BEFORE UPDATE ON writing_personal_binding
FOR EACH ROW EXECUTE FUNCTION writing_binding_guard();
REVOKE ALL ON FUNCTION writing_binding_guard() FROM PUBLIC;

CREATE TABLE writing_personal_confirmation (
 receipt uuid PRIMARY KEY REFERENCES writing_first_receipt(receipt),
 binding uuid NOT NULL REFERENCES writing_personal_binding(binding)
);
REVOKE ALL ON writing_personal_binding,writing_personal_confirmation FROM PUBLIC,writing_duc_approver;
REVOKE EXECUTE ON FUNCTION writing_first_confirm(uuid,jsonb,uuid),
 writing_review_approve(uuid,integer,jsonb,uuid) FROM PUBLIC,writing_duc_approver;

CREATE FUNCTION writing_personal_actor(digest bytea) RETURNS uuid
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE who uuid; idle_until timestamptz; absolute_until timestamptz;
BEGIN
 SELECT b.binding,s.idle_expires_at,s.absolute_expires_at INTO who,idle_until,absolute_until
 FROM writing_personal_binding b
 JOIN mapping.reviewer_account a ON a.email=b.email AND a.google_subject=b.google_subject
 JOIN mapping.reviewer_session s ON s.reviewer_email=a.email AND s.google_subject=a.google_subject
 JOIN writing_approval_actor x ON x.singleton
 JOIN pg_catalog.pg_roles r ON r.oid=x.login_oid
 WHERE b.enabled AND a.status='active' AND s.revoked_at IS NULL
 AND s.token_hash=digest AND octet_length(digest)=32
 AND r.rolname=session_user AND r.rolname='writing_duc_approver' AND r.rolcanlogin AND NOT r.rolsuper
 FOR SHARE OF b,a,s,x;
 IF who IS NULL OR (idle_until>clock_timestamp() AND absolute_until>clock_timestamp()) IS NOT TRUE
 THEN RAISE EXCEPTION 'WRITING_PERSONAL_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN who;
END $$;

CREATE FUNCTION writing_personal_preview(aid uuid,digest bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE snap jsonb; items jsonb; who uuid;
BEGIN
 who:=writing_personal_actor(digest);
 PERFORM 1 FROM term_test_writing_grading_run WHERE attempt_id=aid AND grading_version=1 ORDER BY task_number FOR SHARE;
 snap:=writing_first_snapshot(aid);
 IF snap IS NULL THEN RAISE EXCEPTION 'FIRST_REVIEW_CHANGED'; END IF;
 SELECT jsonb_agg(jsonb_build_object('task',task_number,'essay',essay_text,
 'prompt',prompt_text,'words',word_count,'score',task_score,'criteria',result_json->'criteria',
 'report',result_json->>'report') ORDER BY task_number)
 INTO items FROM term_test_writing_grading_run
 WHERE attempt_id=aid AND grading_version=1;
 IF snap IS DISTINCT FROM writing_first_snapshot(aid) OR who IS DISTINCT FROM writing_personal_actor(digest)
 THEN RAISE EXCEPTION 'FIRST_REVIEW_CHANGED'; END IF;
 RETURN jsonb_build_object('snapshot',snap,'items',items);
END $$;

CREATE FUNCTION writing_personal_confirm(aid uuid,expected jsonb,ref uuid,digest bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE who uuid;
BEGIN
 who:=writing_personal_actor(digest);
 PERFORM writing_first_confirm(aid,expected,ref);
 INSERT INTO writing_personal_confirmation(receipt,binding) VALUES(ref,who);
 IF who IS DISTINCT FROM writing_personal_actor(digest) THEN RAISE EXCEPTION 'FIRST_REVIEW_CHANGED'; END IF;
 RETURN ref;
END $$;

CREATE FUNCTION writing_personal_receipt(aid uuid,ref uuid,digest bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE who uuid; matched boolean;
BEGIN
 who:=writing_personal_actor(digest);
 matched:=EXISTS(SELECT FROM writing_first_receipt r JOIN writing_personal_confirmation c USING(receipt)
 WHERE r.receipt=ref AND r.attempt_id=aid AND c.binding=who);
 IF who IS DISTINCT FROM writing_personal_actor(digest) THEN RAISE EXCEPTION 'FIRST_REVIEW_CHANGED'; END IF;
 RETURN matched;
END $$;
REVOKE ALL ON FUNCTION writing_personal_actor(bytea),writing_personal_preview(uuid,bytea),
 writing_personal_confirm(uuid,jsonb,uuid,bytea),writing_personal_receipt(uuid,uuid,bytea) FROM PUBLIC;
CREATE FUNCTION writing_personal_published(aid uuid,digest bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE who uuid; ref uuid;
BEGIN
 who:=writing_personal_actor(digest);
 SELECT r.receipt INTO ref FROM writing_first_receipt r
 JOIN writing_personal_confirmation c USING(receipt)
 JOIN term_test_writing_grading_final f ON f.attempt_id=r.attempt_id
 WHERE r.attempt_id=aid AND c.binding=who AND f.grading_version=1 AND f.status='ready'
 AND f.task_1_run_id IS NOT DISTINCT FROM (r.snapshot#>>'{tasks,1,run}')::uuid
 AND f.task_2_run_id IS NOT DISTINCT FROM (r.snapshot#>>'{tasks,2,run}')::uuid
 AND f.writing_score=(r.snapshot->>'writing')::numeric;
 IF who IS DISTINCT FROM writing_personal_actor(digest) THEN RAISE EXCEPTION 'FIRST_REVIEW_CHANGED'; END IF;
 RETURN ref;
END $$;
REVOKE ALL ON FUNCTION writing_personal_published(uuid,bytea) FROM PUBLIC;
