// Lab only. No HTTP endpoint. A dedicated client must be outside any transaction.
// Re-evaluate only a frozen proposal; the operator cannot supply a score or a new essay.
import {isDeepStrictEqual} from 'node:util';
import {schemaName} from './sitting.mjs';
import {publication,publicWriting} from './short-review.mjs';

export function recoverable(a,j,s) {
  const w=s.sections?.writing;
  if(!w?.answers || typeof w.answers.essay!=='string' || !j.input?.essay) return null;
  if (a.policy!=='figure-1' || j.status!=='review_required' || j.claim_id!==null ||
      j.result?.reason!=='support' || s.phase!=='complete' || s.id!==j.attempt_id ||
      s.examId!==a.examId || s.studentId!==j.student_id || s.writingVersion!==a.writingVersion ||
      !isDeepStrictEqual(w.result,{status:'review_required'}) ||
      w.answers.essay.trim()!==j.input.essay || j.input.imageSha256!==a.imageSha) return null;
  const proposal=j.result.candidate;
  if (!proposal || proposal.rubricVersion!==j.input.rubricVersion ||
      !Array.isArray(proposal.criteria) || proposal.criteria.length!==4 ||
      !proposal.criteria.every(c=>Number.isFinite(c.band) && c.band>=0 && c.band<=9 && Number.isInteger(2*c.band)) ||
      Math.floor(proposal.criteria.reduce((total,c)=>total+c.band,0)/2)/2!==proposal.band) return null;
  if (!proposal.criteria.every((c,i)=>c.code===['TA','CC','LR','GRA'][i]) ||
      j.input.wordCount!==j.input.essay.trim().split(/\s+/u).length || j.input.wordCount>=150 ||
      !proposal.figureReview || (proposal.figureReview.status==='reference' &&
        proposal.figureReview.imageSha256!==a.imageSha)) return null;
  const checked=publication(a,j.input,'ready',proposal);
  return checked.status==='ready' ? checked.result : null;
}

export async function replayTrial(db,{examId,attemptId,studentId,classId}) {
  const schema=schemaName(examId);
  await db.query('BEGIN');
  try {
    const {rows}=await db.query(`SELECT j.*,a.state,s.image_sha,s.writing_version
      FROM ${schema}.mock_writing_job j
      JOIN ${schema}.mock_attempt a ON a.student_id=j.student_id AND a.state->>'id'=j.attempt_id::text
      JOIN public.mock56_sitting s ON s.exam_id=a.exam_id
      WHERE a.exam_id=$1 AND j.attempt_id=$2 AND j.student_id=$3 AND a.class_id=$4
        AND s.enabled_ms>0 AND s.created_ms>s.enabled_ms
      FOR UPDATE OF a,j`,[examId,attemptId,studentId,classId]);
    const j=rows[0];
    const candidate=rows.length===1 && j.state.classId===classId && recoverable({
      examId,policy:'figure-1',imageSha:j.image_sha,writingVersion:j.writing_version
    },j,j.state);
    if (!candidate) {await db.query('ROLLBACK');return false}
    const audit={reason:j.result.reason,criteria:j.result.criteria,method:'stored-support-recheck'};
    const first=await db.query(`UPDATE ${schema}.mock_writing_job SET status='ready',result=$2::jsonb
      WHERE attempt_id=$1 AND status='review_required' AND claim_id IS NULL RETURNING attempt_id`,
      [attemptId,JSON.stringify({...candidate,reviewRecovery:audit})]);
    const second=await db.query(`UPDATE ${schema}.mock_attempt SET state=jsonb_set(state,'{sections,writing,result}',$4::jsonb)
      WHERE exam_id=$1 AND student_id=$2 AND state->>'id'=$3 AND state#>>'{sections,writing,result,status}'='review_required'
      RETURNING student_id`,[examId,studentId,attemptId,JSON.stringify(publicWriting('ready',candidate))]);
    if(first.rows.length!==1 || second.rows.length!==1) throw new Error('TRIAL_RECHECK_CONFLICT');
    await db.query('COMMIT');
    return true;
  } catch(error) {
    await db.query('ROLLBACK');throw error;
  }
}
