-- Only publishes independent practice. No insert into a course, assignment or review.
BEGIN;
SET LOCAL lock_timeout='2s';
CREATE SCHEMA practice67_source;
REVOKE ALL ON SCHEMA practice67_source FROM PUBLIC;
CREATE TABLE practice67_source.rooms(
 class_id bigint PRIMARY KEY CHECK(class_id>0), class_code text UNIQUE NOT NULL CHECK(class_code~'^IC[0-9]+$'),
 observed timestamptz NOT NULL
);
CREATE TABLE practice67_source.people(
 class_id bigint NOT NULL, contact bigint NOT NULL CHECK(contact>0),
 ref uuid UNIQUE NOT NULL, label text NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 300),
 present boolean NOT NULL, PRIMARY KEY(class_id,contact)
);
CREATE TABLE practice67_source.watermark(
 singleton boolean PRIMARY KEY CHECK(singleton), observed timestamptz NOT NULL, fingerprint text NOT NULL
);
CREATE VIEW practice67_source.current_rooms AS
 SELECT r.* FROM practice67_source.rooms r
 WHERE r.observed BETWEEN now()-interval '75 minutes' AND now()
 AND NOT EXISTS(SELECT FROM mapping.classroom_course_mapping m WHERE m.erp_course_class_id=r.class_id)
 AND NOT EXISTS(SELECT FROM mapping.student_mapping_review v WHERE v.erp_course_class_id=r.class_id)
 AND NOT EXISTS(SELECT FROM mapping.course67_matching_scope s WHERE s.active AND
  ((s.class_id<>r.class_id AND upper(trim(s.class_code))=r.class_code) OR
  (s.class_id=r.class_id AND (s.class_code<>r.class_code OR s.course_key<>'67' OR s.source_key<>'erp:course:5'))));

-- One complete set from the authenticated ERP reader. Row locks serialize delayed refreshes.
CREATE FUNCTION practice67_source.publish(payload jsonb) RETURNS text LANGUAGE plpgsql
SET search_path=pg_catalog AS $fn$
DECLARE stamp timestamptz := (payload->>'observed')::timestamptz;
 prev practice67_source.watermark%ROWTYPE;
 fp text := encode(sha256(convert_to((payload-'observed')::text,'UTF8')),'hex');
BEGIN
 IF (payload->>'course') IS DISTINCT FROM '67' OR payload->'complete' IS DISTINCT FROM 'true'::jsonb
 OR jsonb_typeof(payload->'rooms') IS DISTINCT FROM 'array' OR jsonb_array_length(payload->'rooms')>200
 OR stamp IS NULL OR stamp NOT BETWEEN now()-interval '10 minutes' AND now() THEN
  RAISE EXCEPTION 'INCOMPLETE_SOURCE';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtext('practice67_source.publish'));
 SELECT * INTO prev FROM practice67_source.watermark;
 IF prev.observed>stamp THEN RETURN 'older'; END IF;
 IF prev.observed=stamp THEN
  IF prev.fingerprint<>fp THEN RAISE EXCEPTION 'CONFLICTING_SOURCE'; END IF;
  RETURN 'replay';
 END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(payload->'rooms') x WHERE
    jsonb_typeof(x->'people') IS DISTINCT FROM 'array' OR x->>'code' IS NULL OR x->>'id' IS NULL
    OR x->>'id' !~ '^[1-9][0-9]{0,17}$' OR x->>'code' !~ '^IC[0-9]+$') THEN
  RAISE EXCEPTION 'INVALID_ROOM';
 END IF;
 DELETE FROM practice67_source.rooms WHERE class_id NOT IN
  (SELECT (x->>'id')::bigint FROM jsonb_array_elements(payload->'rooms') x);
 INSERT INTO practice67_source.rooms
 SELECT (x->>'id')::bigint,x->>'code',stamp FROM jsonb_array_elements(payload->'rooms') x
 ON CONFLICT(class_id) DO UPDATE SET observed=excluded.observed,class_code=excluded.class_code;
 WITH incoming AS (
  SELECT (x->>'id')::bigint cid,(p->>'contact')::bigint sid,p->>'label' label
  FROM jsonb_array_elements(payload->'rooms') x CROSS JOIN LATERAL jsonb_array_elements(x->'people') p
 )
 INSERT INTO practice67_source.people AS old
 SELECT i.cid,i.sid,coalesce(l.student_ref,gen_random_uuid()),i.label,true
 FROM incoming i JOIN practice67_source.current_rooms r ON r.class_id=i.cid
 LEFT JOIN learning.class_student_public_ref l ON l.erp_course_class_id=i.cid AND l.erp_student_contact_id=i.sid
 WHERE EXISTS(SELECT FROM mapping.student_identity_mapping ident WHERE ident.erp_student_contact_id=i.sid
   AND ident.status='approved' AND ident.google_user_id ~ '^[1-9][0-9]{0,31}$' AND NOT EXISTS(
   SELECT FROM mapping.student_identity_mapping other WHERE other.status='approved' AND other.id<>ident.id
   AND (other.google_user_id=ident.google_user_id OR other.erp_student_contact_id=ident.erp_student_contact_id)))
 ON CONFLICT(class_id,contact) DO UPDATE SET present=true,label=excluded.label
 WHERE NOT old.present OR old.label<>excluded.label;
 UPDATE practice67_source.people o SET present=false,label='-' WHERE o.present AND NOT EXISTS(
   SELECT FROM jsonb_array_elements(payload->'rooms') x CROSS JOIN LATERAL jsonb_array_elements(x->'people') p
   WHERE o.class_id=(x->>'id')::bigint AND o.contact=(p->>'contact')::bigint);
 INSERT INTO practice67_source.watermark VALUES(true,stamp,fp)
 ON CONFLICT(singleton) DO UPDATE SET observed=excluded.observed,fingerprint=excluded.fingerprint;
 RETURN 'accepted';
END $fn$;
REVOKE ALL ON FUNCTION practice67_source.publish(jsonb) FROM PUBLIC;
-- Keep a previously issued practice ID when the first Classroom review is created.
-- This does not approve a review or modify an existing student's account.
CREATE FUNCTION practice67_source.continue_ref() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE prior uuid;
BEGIN
 SELECT p.ref INTO prior FROM practice67_source.people p
 WHERE p.class_id=NEW.erp_course_class_id AND p.contact=NEW.erp_student_contact_id
 AND EXISTS(SELECT FROM mapping.classroom_course_mapping c WHERE c.erp_course_class_id=p.class_id
   AND c.status='approved' AND c.classroom_course_id=NEW.classroom_course_id)
 AND NOT EXISTS(SELECT FROM mapping.student_mapping_review r WHERE r.erp_course_class_id=p.class_id
   AND r.erp_student_contact_id=p.contact)
 AND NOT EXISTS(SELECT FROM mapping.student_mapping_review r WHERE r.public_id=p.ref);
 IF prior IS NOT NULL THEN NEW.public_id:=prior; END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION practice67_source.continue_ref() FROM PUBLIC;
CREATE TRIGGER continue_unpaired_practice_ref BEFORE INSERT ON mapping.student_mapping_review
 FOR EACH ROW WHEN (NEW.classroom_course_id IS NOT NULL) EXECUTE FUNCTION practice67_source.continue_ref();

CREATE OR REPLACE VIEW writing_classroom_access.unpaired_practice WITH (security_barrier=true) AS
WITH verified AS (
 SELECT p.class_id,p.ref,p.label,i.google_user_id
 FROM practice67_source.people p JOIN mapping.student_identity_mapping i ON i.erp_student_contact_id=p.contact
 WHERE p.present AND i.status='approved' AND i.google_user_id ~ '^[1-9][0-9]{0,31}$'
 AND NOT EXISTS(SELECT FROM mapping.student_identity_mapping o WHERE o.status='approved' AND o.id<>i.id
   AND (o.google_user_id=i.google_user_id OR o.erp_student_contact_id=i.erp_student_contact_id))
)
SELECT r.class_id,r.class_code,r.observed AS membership_observed_at,
 v.ref AS student_ref,v.label,v.google_user_id
FROM practice67_source.current_rooms r LEFT JOIN verified v USING(class_id);

CREATE OR REPLACE VIEW k67_context_api_v1.practice_members AS
WITH rooms AS (
 SELECT c.*, c.membership_observed_at BETWEEN now()-interval '36 hours' AND now()
  AND EXISTS (SELECT FROM mapping.erp_class_membership_snapshot e WHERE e.erp_course_class_id=c.class_id)
  AND NOT EXISTS (SELECT FROM mapping.erp_class_membership_snapshot e
    WHERE e.erp_course_class_id=c.class_id AND e.source_state='active'
     AND (e.last_seen_at IS DISTINCT FROM c.membership_observed_at OR nullif(trim(e.registration_status),'') IS NULL))
  AS ready FROM mapping.k67_cta_classes c
), members AS (
 SELECT c.class_id,m.erp_student_contact_id::text AS erp_id, s.public_id::text AS student_ref,s.erp_student_name_snapshot AS label
 FROM rooms c JOIN mapping.erp_class_membership_snapshot m ON m.erp_course_class_id=c.class_id
 JOIN mapping.student_mapping_review s ON s.erp_course_class_id=c.class_id
  AND s.erp_student_contact_id=m.erp_student_contact_id AND s.classroom_course_id=c.course_id
 WHERE c.ready AND m.source_state='active' AND lower(trim(m.registration_status))='on_going'
 AND s.status='approved' AND s.classroom_user_id IS NOT NULL
)
SELECT c.class_id::text AS id,c.class_code AS "classCode",c.ready,
 m.student_ref AS "studentRef",m.label AS name,m.erp_id AS "erpId"
FROM rooms c LEFT JOIN members m USING(class_id)
UNION ALL
SELECT r.class_id::text,r.class_code,r.membership_observed_at BETWEEN now()-interval '75 minutes' AND now(),
 r.student_ref::text,r.label,l.contact::text
FROM mapping.k67_practice_rooms r LEFT JOIN practice67_source.people l
 ON l.class_id=r.class_id AND l.ref=r.student_ref AND l.present;
COMMIT;
