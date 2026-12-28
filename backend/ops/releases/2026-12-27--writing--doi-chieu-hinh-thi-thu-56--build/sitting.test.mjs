import test from 'node:test';
import assert from 'node:assert/strict';
import {bindSitting,bindBundle,original,schemaName} from './sitting.mjs';
import {createHash} from 'node:crypto';
const id=original+'-b7';
const writingFigure=Buffer.from('chart');
const imageSha=createHash('sha256').update(writingFigure).digest('hex');
const bundle={writingVersion:'0123456789abcdef',writing:{figure:{sha256:imageSha}},writingFigure};
const record={exam_id:id,writing_version:bundle.writingVersion,image_sha:imageSha,enabled_ms:'200',created_ms:'201'};
function fake(rows=[record],current='mock56_b7'){
 const seen=[];
 const query=async (sql,params)=>{
  seen.push(sql);
  if(sql.startsWith('SELECT exam_id')){
   assert.deepEqual(params,[id]);return {rows};
  }
  if(sql.startsWith('SELECT current_schema'))return {rows:[{current}]};
  return {rows:[]};
 };
 return {seen,query,transaction:fn=>fn({query})};
}
test('legacy never opens or creates the registry',async()=>{
 const db=fake();
 const old=await bindSitting(db,original);
 assert.equal(old.allocation,null);assert.equal(old.engine,db);
 assert.equal(bindBundle(bundle,null),bundle);
 assert.deepEqual(db.seen,[]);
});
test('strictly later than a positive activation, not equal or earlier',async()=>{
 for(const [enabled_ms,created_ms,policy] of [[200,201,'figure-1'],[200,200,'legacy'],[200,199,'legacy'],[null,201,'legacy'],[0,201,'legacy'],[1,2,'figure-1']]){
  const {allocation}=await bindSitting(fake([{...record,enabled_ms,created_ms}]),id);
  assert.equal(allocation.policy,policy);assert.equal(allocation.createdMs,created_ms);
  assert.equal(allocation.enabledMs,Number(enabled_ms));assert.equal(allocation.examId,id);
  assert.ok(Object.isFrozen(allocation));
 }
 for(const [enabled_ms,created_ms] of [[1,0],[20,-1],[1,'bad'],[-1,200],[0.5,200],[10,Number.MAX_SAFE_INTEGER+1]]){
  await assert.rejects(bindSitting(fake([{...record,enabled_ms,created_ms}]),id),/MOCK_SITTING_TIME/);
 }
});
test('unregistered, mismatched and unavailable schemas cannot touch the old queue',async()=>{
 assert.equal(schemaName(id),'mock56_b7');
 for(const invalid of [undefined,null,'',original,original+'-',original+'-A',original+'-b7 ',original+'-'+'b'.repeat(33)])
  assert.throws(()=>schemaName(invalid),/MOCK_SITTING_INVALID/);
 for(const rows of [[],[record,record],[{...record,exam_id:original}]])
  await assert.rejects(bindSitting(fake(rows),id),/MOCK_SITTING_UNKNOWN/);
 for(const current of [null,'public','mock56_c']){
  const raw=fake(undefined,current);
  const {engine}=await bindSitting(raw,id);
  await assert.rejects(engine.query('READ WRITING'),/MOCK_SITTING_SCHEMA/);
  assert.ok(!raw.seen.includes('READ WRITING'));
 }
 const raw=fake();const {engine}=await bindSitting(raw,id);
 await engine.query('ONE');await engine.transaction(tx=>tx.query('TWO'));
 const seq=['SET LOCAL search_path TO mock56_b7','SELECT current_schema() AS current'];
 assert.deepEqual(raw.seen.slice(1),[...seq,'ONE',...seq,'TWO']);
});
test('do not bind a different version, hash or chart',async()=>{
 const {allocation}=await bindSitting(fake(),id);
 assert.equal(bindBundle(bundle,allocation).examId,id);
 for(const changed of [{writingVersion:'new'},{writing:null},{writing:{}},{writing:{figure:null}},{writing:{figure:{sha256:'other'}}},{writingFigure:Buffer.from('different')},{writingFigure:undefined}])
  assert.throws(()=>bindBundle({...bundle,...changed},allocation),/MOCK_SITTING_ASSET/);
});

import {teacherFigure} from './sitting.mjs';
test('only the completed sitting matching the original writing version carries teacher evidence',()=>{
 const a={policy:'figure-1',examId:'new',writingVersion:'w',imageSha:'abc'};
 const b={writing:{figure:{type:'image/png',alt:'graph'}},writingFigure:Buffer.from('test')};
 const s={phase:'complete',examId:'new',writingVersion:'w',sections:{writing:{result:{grading:{figureReview:{status:'unverified'}}}}}};
 assert.deepEqual(teacherFigure(s,b,a),{type:'image/png',alt:'graph',sha256:'abc',base64:'dGVzdA=='});
 for(const data of [undefined,{...a,policy:'legacy'}])assert.equal(teacherFigure(s,b,data),undefined);
 for(const edit of [{examId:'other'},{writingVersion:'old'},{phase:'writing'},{sections:{}},{sections:{writing:{}}},{sections:{writing:{result:{}}}},{sections:{writing:{result:{grading:{}}}}}])
  assert.equal(teacherFigure({...s,...edit},b,a),undefined);
});
