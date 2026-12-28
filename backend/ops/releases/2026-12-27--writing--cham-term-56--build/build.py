"""Apply to an isolated copy of the deployed module. Refuse unknown versions."""
from pathlib import Path
from hashlib import sha256
import sys
src,dest,policy=map(Path,sys.argv[1:])
data=src.read_bytes()
if sha256(data).hexdigest()!='c78aa862d731a77da3ed2b9a3a6a00b9fb82161d6cce9f360c280f66fa296b02':
 raise ValueError('Unexpected receiver revision')
if sha256(policy.read_bytes()).hexdigest()!='ac12f68df28a1620233732209ea3b5fd58040aa854de5cb1f15817eab296e9c6':
 raise ValueError('Unexpected policy revision')
if src.resolve()==dest.resolve() or dest.exists():raise ValueError('Use a fresh output path')
s=data.decode()
def patch(old,new):
 global s
 if s.count(old)!=1:raise ValueError(old)
 s=s.replace(old,new)
patch("import crypto", "import {sumBands, finalHalf, shortHighTerm} from './writing-policy.js';\nimport crypto")
patch("  const writingScore = task1Only ?", """  if (runsResult.rows.some(shortHighTerm)) return null;
  const scored = task1Only ? task1 : task2;
  const policy = scored.result_json?.policy;
  if (policy && (policy.version!=='term-final-half-v2' || runsResult.rows.length!==1 ||
      policy.task!==Number(scored.task_number) || policy.slug!==attemptSlug.rows[0]?.test_slug)) {
    throw new TermTestWritingGradingError('WRITING_POLICY_MISMATCH','Cần đối chiếu kỳ thi.',409);
  }
  const writingScore = policy ? finalHalf([scored.result_json.halfSum]) : task1Only ?""")
patch("  onResultStored = null,", """  miniReader = process.env.K56_MINI_GUIDANCE_READER==='1',
  classPolicyReader = process.env.K56_WRITING_CLASS_READER==='1',
  onResultStored = null,""")
patch("      for (const taskNumber of taskNumbers) {","""      let policy=null;
      const mini=testSlug==='mini-test-k56';
      if ((miniReader && mini) || (classPolicyReader && ['term-test-1-k56','term-test-2-k56'].includes(testSlug))) {
        const {rows}=await client.query(`SELECT id::text, assigned_at>activation_snapshot AS active
          FROM assessment_k56.writing_class_policy WHERE class_id=$1 AND test_slug=$2`,
          [attemptResult.rows[0].erp_course_class_id,testSlug]);
        if(rows.length!==1) throw new TermTestWritingGradingError('WRITING_CLASS_UNVERIFIED','Cần đối chiếu lớp.',409);
        if(rows[0].active===true){
          const task=testSlug==='term-test-2-k56'?1:2;
          if(taskNumbers.length!==1 || taskNumbers[0]!==task)
            throw new TermTestWritingGradingError('WRITING_TASK_MISMATCH','Cần đối chiếu Task.',409);
          policy={version:mini?'mini-guided-v1':'term-final-half-v2',examId:rows[0].id,slug:testSlug,task};
        }
      }
      for (const taskNumber of taskNumbers) {""")
patch('prompt_image_url, essay_text, word_count, status','prompt_image_url, essay_text, word_count, status, result_json')
patch("$7, $8, 'queued')","$7, $8, 'queued', $9::jsonb)")
patch('countWords(essays[taskNumber])','countWords(essays[taskNumber]), policy ? JSON.stringify({policy}) : null')
patch('run.status AS run_status, attempt.test_slug',"run.status AS run_status, run.grading_version, run.result_json AS saved_result, run.result_json->'policy' AS policy, attempt.test_slug")
s="import {isDeepStrictEqual} from 'node:util';\n"+s
patch("      if (job.status === 'complete') {", """      // Never validate a different grading run against the primary run's essay.
      if (Number(job.grading_version) !== GRADING_VERSION) {
        const primary = await client.query(`SELECT 1 FROM assessment.term_test_writing_grading_run
          WHERE attempt_id=$1 AND grading_version=$2 AND result_json->>'policy' IS NOT NULL
          LIMIT 1`,[job.attempt_id,GRADING_VERSION]);
        if (job.policy || primary.rows.length) {
          throw new TermTestWritingGradingError('WRITING_POLICY_MISMATCH','Cần đối chiếu phiên chấm Writing.',409);
        }
      }
      if (job.policy && job.run_status === 'complete') {
        const mini = job.test_slug === 'mini-test-k56';
        const saved = job.saved_result;
        const replay = mini ? normalizeMiniHomeworkResult(result)
          : normalizeTaskResult(Number(job.task_number), result, true, job.test_slug === 'term-test-2-k56' ? 1 : 2);
        if (mini ? result?.mode !== 'homework' || replay.lmsUrl !== saved.lmsUrl
          : (result.protocol !== undefined && result.protocol !== 'legacy-v1') ||
            !isDeepStrictEqual(replay.criteria, saved.criteria) || replay.report !== saved.report ||
            replay.taskScore !== saved.taskScore || saved.halfSum !== sumBands(job.policy.task,replay.criteria)) {
          throw new TermTestWritingGradingError('WRITING_GRADING_RECEIPT_CONFLICT',
            'Đã nhận kết quả khác cho bài này. Giữ bản đã lưu để đối chiếu.',409);
        }
      }
      if (job.status === 'complete') {""")
patch("      for (const criterion of normalized.criteria || []) {","""      // A response may arrive after the original Writing was replaced or withdrawn.
      // Compare every Task of this grading version, including a previously received sibling.
      if (job.policy && job.run_status !== 'complete') {
        const source = await client.query(`SELECT r.task_number,
            r.essay_text = CASE r.task_number WHEN 1 THEN a.writing_task_1 WHEN 2 THEN a.writing_task_2 END AS matches
          FROM assessment.term_test_writing_grading_run r
          JOIN assessment.term_test_attempt a ON a.id=r.attempt_id
          WHERE r.attempt_id=$1 AND r.grading_version=$2 AND a.writing_submitted_at IS NOT NULL
            AND a.superseded_at IS NULL
          ORDER BY r.task_number`,[job.attempt_id,GRADING_VERSION]);
        const required = [job.policy.task];
        if (!Array.isArray(required) || source.rows.length !== required.length ||
            source.rows.some((r,i)=>r.matches !== true || Number(r.task_number) !== required[i])) {
          throw new TermTestWritingGradingError('WRITING_SOURCE_CHANGED',
            'Bài đã nộp không còn khớp với bài được chấm. Cần đối chiếu trước khi trả kết quả.',409);
        }
      }
      if(isMini && job.policy) {
        if (!isMiniHomework || job.policy.version!=='mini-guided-v1' ||
            job.policy.slug!==job.test_slug || job.policy.task!==2 || Number(job.task_number)!==2 ||
            !/^[1-9][0-9]*$/.test(job.policy.examId) || new URL(normalized.lmsUrl).searchParams.getAll('v').length!==1)
          throw new TermTestWritingGradingError('WRITING_POLICY_MISMATCH','Cần đối chiếu phiên Mini.',409);
        normalized.policy=job.policy;
      } else if(job.policy) {
        if (job.policy.slug!==job.test_slug || job.policy.task!==Number(job.task_number) ||
            job.policy.version!=='term-final-half-v2' || isMini || (result.protocol!==undefined && result.protocol!=='legacy-v1'))
          throw new TermTestWritingGradingError('WRITING_POLICY_MISMATCH','Gói khác phiên.',409);
        normalized.policy=job.policy;
        normalized.protocol='legacy-v1';
        normalized.halfSum=sumBands(job.policy.task,normalized.criteria);
        normalized.rawMean=normalized.halfSum/8;
      }
      for (const criterion of normalized.criteria || []) {""")
review=policy.with_name('writing-length.js').read_bytes()
if sha256(review).hexdigest()!='2ce72b8130b3264257154b80558096890421dcf40325f8005eee2ded5050bb25':
 raise ValueError('Unexpected length review revision')
patch('      ...(run.result_json || {}),',"      ...(run.result_json || {}),\n      ...(run.result_json?.policy?.version==='term-final-half-v2' ? {\n        lengthReview:reviewLength(Number(run.task_number),run.word_count,run.result_json)\n      } : {}),")
s="import {reviewLength} from './writing-length.js';\n"+s
evidence=policy.with_name('writing-evidence.js').read_bytes()
if sha256(evidence).hexdigest()!='d1b56643bec0fcb593343a161e28943d06aaaaf25d192351e414523a9a13eabb':
 raise ValueError('Unexpected evidence revision')
patch('    run.word_count,\r\n    run.result_json,' if '\r\n    run.result_json,' in s else '    run.word_count,\n    run.result_json,','    run.prompt_text, run.essay_text, run.word_count,\n    run.result_json,')
patch('lengthReview:reviewLength(Number(run.task_number),run.word_count,run.result_json)','lengthReview:reviewLength(Number(run.task_number),run.word_count,run.result_json),\n        evidenceReview:reviewEvidence(Number(run.task_number),run.prompt_text,run.essay_text,run.result_json)')
s="import {reviewEvidence} from './writing-evidence.js';\n"+s
mini=Path(__file__).with_name('mini-guidance.js').read_bytes()
if sha256(mini).hexdigest()!='7d42cd30e1be85cac85e8d8f661d740645a502df67fef1d3274b67d901600e10':
 raise ValueError('Unexpected Mini guidance revision')
patch("    run.prompt_text, run.essay_text, run.word_count,", "    run.prompt_text, run.essay_text, run.word_count, attempt.writing_task_2=run.essay_text AS exact_submission,")
patch("    if (viewUrl) {",'''    if (viewUrl) {
      const source=runs[0];
      const binding=source.result_json?.policy;
      const guidance=runs.length===1 && source.exact_submission && Number(source.task_number)===2 &&
        binding?.slug==='mini-test-k56' && binding.task===2 && source.status==='complete'
        ? readMiniReview(source.essay_text,binding,viewUrl) : null;
      if (!guidance && runs.some(run=>run.result_json?.policy)) {
        return { status:'review_required', reviewReason:'submission_mismatch',
          ready:true, mode:'homework', readyAt:source.ready_at };
      }''')
patch("mode: 'homework', lmsUrl: viewUrl,", "mode: 'homework', lmsUrl: viewUrl, ...(guidance ? {guidance} : {}),")
s="import {readMiniReview} from './mini-guidance.js';\n"+s
patch('lengthReview:reviewLength(Number(run.task_number),run.word_count,run.result_json)', "reviewTextSha256:typeof run.essay_text==='string' ? crypto.createHash('sha256').update(run.essay_text,'utf8').digest('hex') : null,"+'\n        '+'lengthReview:reviewLength(Number(run.task_number),run.word_count,run.result_json)')
patch("    final.status AS final_status,", "    final.status AS final_status,\n    (final.grading_version=run.grading_version AND run.id=CASE run.task_number\n      WHEN 1 THEN final.task_1_run_id WHEN 2 THEN final.task_2_run_id END) AS selected_run,")
patch("  const runs = result.rows;", "  const runs = result.rows;\n  // A final can point at a different review. Never pair its score with the initial feedback.\n  if (runs[0]?.final_status === 'ready' && runs.some(r=>r.result_json?.policy?.version==='term-final-half-v2')\n      && runs.some(r=>r.selected_run !== true)) {\n    return { ...serializePending(runs.map(r=>({task_number:r.task_number,status:'review_required'}))),\n      reviewReason:'writing_run_mismatch' };\n  }")
patch("    ready_at = COALESCE(assessment.term_test_writing_grading_final.ready_at, now()),\n    updated_at = now();", "    ready_at = COALESCE(assessment.term_test_writing_grading_final.ready_at, now()),\n    updated_at = now()\n  WHERE NOT $8::boolean OR assessment.term_test_writing_grading_final.status <> 'ready';")
patch("    writingScore\n  ]);", "    writingScore, Boolean(policy)\n  ]);")
patch('async function readStatus(client, attemptToken) {','async function readStatus(client, attemptToken, published = false) {')
patch('AND run.grading_version = $2',"AND run.grading_version = CASE\n      WHEN $3::boolean AND to_jsonb(final)->>'writing_review_receipt_id' IS NOT NULL\n      THEN final.grading_version ELSE $2 END")
patch('ORDER BY run.task_number;`, [attemptToken, GRADING_VERSION]);','ORDER BY run.task_number;`, [attemptToken, GRADING_VERSION, published]);')
patch('return readStatus(executor, attemptToken);','return readStatus(executor, attemptToken, true);')
patch('return readStatus(client, attemptToken);','return readStatus(client, attemptToken, true);')
patch('SELECT id::text, task_number, task_score, status, result_json','SELECT id::text, task_number, task_score, status, result_json, word_count')
patch('  const runs = result.rows;',"  const runs = result.rows;\n  if (runs[0]?.final_status!=='ready' && runs.some(shortHighTerm)) {\n    const states=runs.map(r=>shortHighTerm(r)?{task_number:r.task_number,status:'review_required'}:r);\n    return {...serializePending(states),reviewReason:'short_high'};\n  }")
dest.write_bytes(s.encode())
(dest.parent/'mini-guidance.js').write_bytes(mini)
(dest.parent/'writing-evidence.js').write_bytes(evidence)
(dest.parent/'writing-length.js').write_bytes(review)
(dest.parent/'writing-policy.js').write_bytes(policy.read_bytes())
print('receiver',sha256(dest.read_bytes()).hexdigest())
