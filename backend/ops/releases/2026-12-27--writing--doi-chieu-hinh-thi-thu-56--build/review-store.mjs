// Isolated lab only. Use the sitting-bound transaction and the server's fixed owner.
import {randomUUID,createHash} from 'node:crypto';
import {reviewCandidate} from './review-candidate.mjs';
import {publicWriting} from './short-review.mjs';
import {reviewAction} from './review-service.mjs';

export const receiptsDDL=`CREATE TABLE IF NOT EXISTS mock_first_receipt(
 attempt_id uuid PRIMARY KEY,receipt uuid NOT NULL UNIQUE,student_id text NOT NULL,
 class_id text NOT NULL, exam_id text NOT NULL, owner_subject text NOT NULL,
 snapshot text NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp())`;

function requireMatch(ok){if(!ok)throw Error('REVIEW_CONFLICT')}
export function reviewStore(engine,a,owner,clock){
 const perform=action=>async (b,auth)=>engine.transaction(async db=>{
   const ownerMatches=()=>typeof owner.email==='string' && owner.email.trim()!=='' &&
      typeof owner.subject==='string' && owner.subject.trim()!=='' && auth.email===owner.email && auth.subject===owner.subject &&
      Number.isSafeInteger(auth.expires) && auth.expires>clock();
   requireMatch(a?.policy==='figure-1' && a.examId===b.examId && ownerMatches());
   const ids=[b.examId,b.attemptId,b.studentId,b.classId];
   if(action==='receipt'){
     const known=await db.query(`SELECT receipt FROM mock_first_receipt WHERE exam_id=$1 AND
       attempt_id=$2 AND student_id=$3 AND class_id=$4 AND receipt=$5 AND owner_subject=$6`,
       [...ids,b.receipt,auth.subject]);
     requireMatch(ownerMatches());
     return {status:known.rows.length===1 && known.rows[0].receipt===b.receipt?'confirmed':'unverified',receipt:b.receipt};
   }
   requireMatch(owner.enabled===true);
   await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[a.examId+':'+b.studentId]);
   const {rows}=await db.query(`SELECT j.*,m.state FROM mock_writing_job j
     JOIN mock_attempt m ON m.student_id=j.student_id AND m.state->>'id'=j.attempt_id::text
     JOIN public.mock56_sitting t ON t.exam_id=m.exam_id
     WHERE m.exam_id=$1 AND j.attempt_id=$2 AND m.student_id=$3 AND m.class_id=$4
       AND t.enabled_ms=$5 AND t.created_ms=$6 AND t.image_sha=$7 AND t.writing_version=$8
     FOR UPDATE OF m,j`,[...ids,a.enabledMs,a.createdMs,a.imageSha,a.writingVersion]);
   const j=rows[0];
   requireMatch(rows.length===1 && j.state.classId===b.classId && j.attempt_id===b.attemptId && j.student_id===b.studentId);
   const info=reviewCandidate(a,j,j.state);
   requireMatch(info && ownerMatches() && owner.enabled===true);
   const receipt=action==='preview'?randomUUID():b.receipt;
   const snapshot=createHash('sha256').update(JSON.stringify([receipt,ids,a,auth.subject,j.input,j.result,j.state.sections.writing])).digest('hex');
   const candidate=j.result.candidate;
   if(action==='preview')return {...b,status:'review_required',snapshot,receipt,
      essay:j.input.essay,wordCount:j.input.wordCount,imageSha:a.imageSha,candidate,additional:info};
   requireMatch(action==='confirm' && info.reason===null && info.criteria.length===0 && snapshot===b.snapshot);
   await db.query(`INSERT INTO mock_first_receipt(exam_id,attempt_id,student_id,class_id,receipt,owner_subject,snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[...ids,b.receipt,auth.subject,snapshot]);
   const job=await db.query(`UPDATE mock_writing_job SET status='ready',result=$2::jsonb
     WHERE attempt_id=$1 AND status='review_required' AND claim_id IS NULL RETURNING attempt_id`,
     [b.attemptId,JSON.stringify(candidate)]);
   const state=await db.query(`UPDATE mock_attempt SET state=jsonb_set(state,'{sections,writing,result}',$4::jsonb)
     WHERE exam_id=$1 AND student_id=$2 AND state->>'id'=$3 AND state#>>'{sections,writing,result,status}'='review_required'
     RETURNING student_id`,[a.examId,b.studentId,b.attemptId,JSON.stringify(publicWriting('ready',candidate))]);
   requireMatch(job.rows.length===1 && job.rows[0].attempt_id===b.attemptId &&
      state.rows.length===1 && state.rows[0].student_id===b.studentId && ownerMatches() && owner.enabled===true);
   return {status:'confirmed',receipt:b.receipt};
 });
 const store={preview:perform('preview'),confirm:perform('confirm'),receipt:perform('receipt')};
 return (action,body,auth)=>reviewAction({action,body,auth,store});
}
