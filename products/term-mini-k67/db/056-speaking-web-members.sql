-- Internal Speaking selector. No ERP contact or Google identity leaves this view.
CREATE VIEW mapping.speaking67_web_members AS
SELECT m.id::bigint AS class_id,m."classCode" AS class_code,c.course_id::text AS course_id,
 m.ready,m."studentRef"::uuid AS student_ref,m.name
FROM k67_context_api_v1.practice_members m
LEFT JOIN mapping.k67_cta_classes c ON c.class_id=m.id::bigint AND c.class_code=m."classCode";
REVOKE ALL ON mapping.speaking67_web_members FROM PUBLIC;
GRANT SELECT ON mapping.speaking67_web_members TO speaking_homework_login;
