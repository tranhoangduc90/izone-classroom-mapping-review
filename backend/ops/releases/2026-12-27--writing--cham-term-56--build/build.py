"""Apply to an isolated copy of the deployed module. Refuse unknown versions."""
from pathlib import Path
from hashlib import sha256
import sys
src,dest,policy=map(Path,sys.argv[1:])
data=src.read_bytes()
if sha256(data).hexdigest()!='c78aa862d731a77da3ed2b9a3a6a00b9fb82161d6cce9f360c280f66fa296b02':
 raise ValueError('Unexpected receiver revision')
if sha256(policy.read_bytes()).hexdigest()!='bd662f53f944ab302471674c6dc647aaa2499335d765e44429af2c16fd5cc945':
 raise ValueError('Unexpected policy revision')
if src.resolve()==dest.resolve() or dest.exists():raise ValueError('Use a fresh output path')
s=data.decode()
def patch(old,new):
 global s
 if s.count(old)!=1:raise ValueError(old)
 s=s.replace(old,new)
patch("import crypto", "import {sumBands, finalHalf} from './writing-policy.js';\nimport crypto")
patch("  const writingScore = task1Only ?", """  const scored = task1Only ? task1 : task2;
  const policy = scored.result_json?.policy;
  if (policy && (policy.version!=='term-final-half-v2' || runsResult.rows.length!==1 ||
      policy.task!==Number(scored.task_number) || policy.slug!==attemptSlug.rows[0]?.test_slug)) {
    throw new TermTestWritingGradingError('WRITING_POLICY_MISMATCH','Cần đối chiếu kỳ thi.',409);
  }
  const writingScore = policy ? finalHalf([scored.result_json.halfSum]) : task1Only ?""")
patch("  onResultStored = null,", """  classPolicyReader = process.env.K56_WRITING_CLASS_READER==='1',
  onResultStored = null,""")
patch("      for (const taskNumber of taskNumbers) {","""      let policy=null;
      if (classPolicyReader && ['term-test-1-k56','term-test-2-k56'].includes(testSlug)) {
        const {rows}=await client.query(`SELECT id::text, assigned_at>activation_snapshot AS active
          FROM assessment_k56.writing_class_policy WHERE class_id=$1 AND test_slug=$2`,
          [attemptResult.rows[0].erp_course_class_id,testSlug]);
        if(rows.length!==1) throw new TermTestWritingGradingError('WRITING_CLASS_UNVERIFIED','Cần đối chiếu lớp.',409);
        if(rows[0].active===true){
          const task=testSlug==='term-test-1-k56'?2:1;
          if(taskNumbers.length!==1 || taskNumbers[0]!==task)
            throw new TermTestWritingGradingError('WRITING_TASK_MISMATCH','Cần đối chiếu Task.',409);
          policy={version:'term-final-half-v2',examId:rows[0].id,slug:testSlug,task};
        }
      }
      for (const taskNumber of taskNumbers) {""")
patch('prompt_image_url, essay_text, word_count, status','prompt_image_url, essay_text, word_count, status, result_json')
patch("$7, $8, 'queued')","$7, $8, 'queued', $9::jsonb)")
patch('countWords(essays[taskNumber])','countWords(essays[taskNumber]), policy ? JSON.stringify({policy}) : null')
patch('run.status AS run_status, attempt.test_slug',"run.status AS run_status, run.result_json->'policy' AS policy, attempt.test_slug")
patch("      for (const criterion of normalized.criteria || []) {","""      if(job.policy) {
        if (job.policy.slug!==job.test_slug || job.policy.task!==Number(job.task_number) ||
            job.policy.version!=='term-final-half-v2' || isMini || (result.protocol!==undefined && result.protocol!=='legacy-v1'))
          throw new TermTestWritingGradingError('WRITING_POLICY_MISMATCH','Gói khác phiên.',409);
        normalized.policy=job.policy;
        normalized.protocol='legacy-v1';
        normalized.halfSum=sumBands(job.policy.task,normalized.criteria);
        normalized.rawMean=normalized.halfSum/8;
      }
      for (const criterion of normalized.criteria || []) {""")
dest.write_bytes(s.encode())
(dest.parent/'writing-policy.js').write_bytes(policy.read_bytes())
print('receiver',sha256(dest.read_bytes()).hexdigest())
