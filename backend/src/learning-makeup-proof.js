// Only a completely empty, correctly scoped Portal session permits ERP evidence.
// Never fill in partial attendance, and never derive membership from headcount alone.
export const registrationProofSql=`SELECT sync.source_run_id::text AS evidence_run
FROM learning.progress_log_roster_sync sync
JOIN mapping.erp_class_membership_snapshot m USING(erp_course_class_id)
WHERE sync.erp_course_class_id=$1::bigint AND sync.state='verified'
  AND sync.source_observed_at>$2::timestamptz AND sync.source_observed_at<=clock_timestamp()
  AND sync.eligible=cardinality($3::bigint[]) AND sync.verified=sync.eligible
  AND m.source_state='active' AND m.registration_status='on_going'
GROUP BY sync.source_run_id
HAVING count(*)=cardinality($3::bigint[])
  AND count(DISTINCT m.erp_student_contact_id)=count(*)
  AND bool_and(coalesce(m.erp_student_contact_id=ANY($3::bigint[])
    AND m.registration_updated_at<$2::timestamptz AND m.last_seen_at>$2::timestamptz
    AND m.last_seen_at<=clock_timestamp() AND m.sync_run_id=sync.source_run_id,false))`;

export async function verifyMakeupRecipients(database,target,ids,confirmed){
  const evidence=confirmed.verifySession(target.portalTarget.id,ids,target.portalTarget.startsAt);
  if(evidence===true)return 'portal';
  if(evidence!=='no_cells'||!ids.length||new Set(ids).size!==ids.length)
    throw Error('MAKEUP_ROSTER_UNVERIFIED');
  const start=target.portalTarget.startsAt.replace(' ','T')+'+07:00';
  const result=await database.query(registrationProofSql,[target.classId,start,ids]);
  if(result.rowCount!==1)throw Error('MAKEUP_ROSTER_UNVERIFIED');
  return 'erp:'+result.rows[0].evidence_run;
}
