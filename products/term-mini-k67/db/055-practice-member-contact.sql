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
SELECT r.class_id::text,r.class_code,r.membership_observed_at BETWEEN now()-interval '36 hours' AND now(),
 r.student_ref::text,r.label,l.erp_student_contact_id::text
FROM mapping.k67_practice_rooms r LEFT JOIN learning.class_student_public_ref l
 ON l.erp_course_class_id=r.class_id AND l.student_ref=r.student_ref;
