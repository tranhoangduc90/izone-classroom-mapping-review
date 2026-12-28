import {createHash} from 'node:crypto';
// One permanent schema per explicitly provisioned sitting. The legacy database stays untouched.
export const original = 'mock-test-k56';
export function schemaName(id) {
  if (typeof id !== 'string' || !/^mock-test-k56-[a-z0-9]{1,32}$/.test(id)) {
    throw new Error('MOCK_SITTING_INVALID');
  }
  return 'mock56_' + id.slice(original.length+1);
}

export async function bindSitting(engine,id) {
  if (id===original) return {engine,allocation:null};
  const schema=schemaName(id);
  const {rows}=await engine.query(
    'SELECT exam_id,created_ms,enabled_ms,writing_version,image_sha FROM public.mock56_sitting WHERE exam_id=$1',[id]);
  if(rows.length!==1 || rows[0].exam_id!==id) throw new Error('MOCK_SITTING_UNKNOWN');
  const row=rows[0], createdMs=Number(row.created_ms), enabledMs=Number(row.enabled_ms);
  if(!Number.isSafeInteger(createdMs)||createdMs<=0||!Number.isSafeInteger(enabledMs)||enabledMs<0)
    throw new Error('MOCK_SITTING_TIME');
  const allocation=Object.freeze({examId:id,createdMs,enabledMs,
    policy:enabledMs>0 && createdMs>enabledMs?'figure-1':'legacy',
    writingVersion:row.writing_version,imageSha:row.image_sha});
  const transaction=fn=>engine.transaction(async tx=>{
    // A missing schema must never fall back to the default queue.
    await tx.query('SET LOCAL search_path TO '+schema);
    const check=await tx.query('SELECT current_schema() AS current');
    if(check.rows[0].current!==schema)throw new Error('MOCK_SITTING_SCHEMA');
    return fn(tx);
  });
  return {allocation,engine:{transaction,close:()=>engine.close(),
    query:(sql,args)=>transaction(tx=>tx.query(sql,args))}};
}

export function bindBundle(bundle,allocation) {
  if(!allocation)return bundle;
  if(bundle.writingVersion!==allocation.writingVersion ||
     bundle.writing?.figure?.sha256!==allocation.imageSha ||
     !bundle.writingFigure?.length ||
     createHash('sha256').update(bundle.writingFigure).digest('hex')!==allocation.imageSha)
    throw new Error('MOCK_SITTING_ASSET');
  return {...bundle,examId:allocation.examId};
}

// Only the authenticated, class-scoped teacher result route may call this.
// bindBundle has verified the immutable asset at the start of this sitting.
export function teacherFigure(state,bundle,allocation) {
  if(allocation?.policy!=='figure-1' || state.phase!=='complete' ||
     state.examId!==allocation.examId || state.writingVersion!==allocation.writingVersion ||
     !state.sections.writing?.result?.grading?.figureReview) return;
  const {type,alt}=bundle.writing.figure;
  return {type,alt,sha256:allocation.imageSha,base64:bundle.writingFigure.toString('base64')};
}
