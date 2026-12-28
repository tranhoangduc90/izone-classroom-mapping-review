import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {randomUUID} from 'node:crypto';

const stubs = new Map([
  ['./review-candidate.mjs','export const reviewCandidate=(a,j)=>j.info'],
  ['./short-review.mjs','export const publicWriting=(status,result)=>({status,grading:result})']
]);
const hooks=registerHooks({resolve(s,c,next){
  return stubs.has(s)
    ? {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(stubs.get(s))}
    : next(s,c);
}});
const {reviewStore}=await import('./review-store.mjs');
hooks.deregister();

const eq=assert.deepEqual, A=randomUUID(), E='mock-test-k56-future';
const body={examId:E,attemptId:A,studentId:'S',classId:'C'};
const auth={email:'demo@example.invalid',subject:'X',expires:20,classIds:['C']};
const allocation={examId:E,policy:'figure-1',enabledMs:1,createdMs:2,imageSha:'a'.repeat(64),writingVersion:'v'};
const grade={band:6}, conflict=/REVIEW_CONFLICT/;

function lab(){
  const owner={email:auth.email,subject:'X',enabled:true};
  const row={attempt_id:A,student_id:'S',input:{essay:'test',wordCount:1},
    result:{candidate:grade},state:{classId:'C',sections:{writing:{}}},
    info:{reason:null,criteria:[]}};
  const x={owner,row,now:10,log:[],writes:[],tx:0};
  const engine={async transaction(fn){
    x.tx++;
    const staged=[];
    const result=await fn({async query(sql,p){
      const op=sql.split(' ').slice(0,2).join(' ');
      x.log.push(op);
      if(x.expire===op)x.now=20;
      if(sql.startsWith('SELECT pg_'))return {rows:[]};
      if(op==='SELECT j.*,m.state'){
        eq(p,[E,A,'S','C',1,2,allocation.imageSha,'v']);
        return {rows:[row]};
      }
      if(op==='SELECT receipt'){
        eq(p,[E,A,'S','C',p[4],'X']);
        const found=x.writes.some(w=>w[0]==='INSERT INTO' &&
          w[1].slice(0,6).every((v,i)=>v===p[i]));
        return {rows:x.rows??(found?[{receipt:p[4]}]:[])};
      }
      staged.push([op,p]);
      if(op==='INSERT INTO')return {rows:[]};
      if(op==='UPDATE mock_writing_job')return {rows:[{attempt_id:A}]};
      if(op==='UPDATE mock_attempt')return {rows:[{student_id:'S'}]};
      assert.fail(sql);
    }});
    x.writes.push(...staged);
    return result;
  }};
  const run=reviewStore(engine,allocation,owner,()=>x.now);
  x.call=(action,extra={},who={})=>run(action,{...body,...extra},{...auth,...who});
  x.preview=async()=>{
    const {receipt,snapshot,status}=await x.call('preview');
    eq(status,'review_required');
    return {receipt,snapshot};
  };
  return x;
}

test('two previews, swapped receipt, manual grade, original score',async()=>{
  const x=lab(),a=await x.preview(),b=await x.preview();
  assert.notEqual(a.receipt,b.receipt);
  assert.notEqual(a.snapshot,b.snapshot);
  for(const k of ['score','band','candidate'])
    await assert.rejects(x.call('confirm',{...a,[k]:9}),/REVIEW_INVALID/);
  eq(x.tx,2);
  await assert.rejects(x.call('confirm',{...a,receipt:b.receipt}),conflict);
  eq(x.log.includes('INSERT INTO'),false);
  eq(await x.call('confirm',a),{status:'confirmed',receipt:a.receipt});
  eq(x.writes,[
    ['INSERT INTO',[E,A,'S','C',a.receipt,'X',a.snapshot]],
    ['UPDATE mock_writing_job',[A,JSON.stringify(grade)]],
    ['UPDATE mock_attempt',[E,'S',A,JSON.stringify({status:'ready',grading:grade})]]
  ]);
});

test('expiry after select or final update rolls back',async()=>{
  for(const op of ['SELECT j.*,m.state','UPDATE mock_attempt']){
    const x=lab(),a=await x.preview();
    x.log.length=0;
    x.expire=op;
    await assert.rejects(x.call('confirm',a),conflict);
    eq(x.log.at(-1),op);
    eq(x.writes,[]);
  }
});

test('disabled owner can only read a matching receipt',async()=>{
  const x=lab(),a=await x.preview(),b=await x.preview(),r={receipt:a.receipt};
  await x.call('confirm',a);
  x.owner.enabled=false;
  x.log.length=0;
  await assert.rejects(x.call('preview'),conflict);
  await assert.rejects(x.call('confirm',a),conflict);
  await assert.rejects(x.call('receipt',r,{subject:'Y'}),conflict);
  eq(await x.call('receipt',r),{...r,status:'confirmed'});
  eq(await x.call('receipt',{receipt:b.receipt}),{receipt:b.receipt,status:'unverified'});
  for(const rows of [[],[{receipt:randomUUID()}],[r,r]]){
    x.rows=rows;
    eq(await x.call('receipt',r),{...r,status:'unverified'});
  }
  x.rows=[r];
  x.expire='SELECT receipt';
  await assert.rejects(x.call('receipt',r),conflict);
  eq(x.log,Array(6).fill('SELECT receipt'));
  eq(x.writes.length,3);
});

test('class and owner identity',async()=>{
  const x=lab();
  await assert.rejects(x.call('preview',{classId:'D'}),/REVIEW_INVALID/);
  eq(x.tx,0);
  for(const who of [{subject:'Y'},{email:'other@example.invalid'},{expires:10}])
    await assert.rejects(x.call('preview',{},who),conflict);
  eq(x.log,[]);
  x.row.state.classId='D';
  await assert.rejects(x.call('preview'),conflict);
});

test('additional review and changed content block confirmation',async()=>{
  for(const change of [j=>j.info.reason='hold',j=>j.info.criteria=['TA'],j=>j.input.essay='changed']){
    const x=lab(),a=await x.preview();
    change(x.row);
    await assert.rejects(x.call('confirm',a),conflict);
    eq(x.log.includes('INSERT INTO'),false);
  }
});
