import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewCandidate as review} from './review-candidate.mjs';

function fixture(){
  const examId='mock-test-k56-future', imageSha='a'.repeat(64), writingVersion='w';
  const essay='Rose slowly. It was higher.', status='review_required';
  const a={examId,imageSha,writingVersion,policy:'figure-1',enabledMs:1,createdMs:2};
  const w={answers:{essay},result:{status}};
  const s={id:'attempt',classId:'C',studentId:'S',examId,phase:'complete',
    writingVersion,sections:{writing:w}};
  const i={essay,wordCount:5,writingVersion,imageSha256:imageSha,
    figurePolicy:{version:a.policy,examId},rubricVersion:'r'};
  const codes=['TA','CC','LR','GRA'];
  const c={rubricVersion:'r',figureReview:{status:'reference',imageSha256:imageSha},
    band:6,criteria:codes.map((code,k)=>({code,band:6,feedback:
      ['Trend “rose slowly”','Reference “it was”','Comparison “higher”','Verb “was”'][k]}))};
  const j={attempt_id:s.id,student_id:s.studentId,claim_id:null,status,input:i,
    result:{reason:'short_high',criteria:codes,candidate:c}};
  return {a,j,s,w,i,c};
}
const clean={reason:null,criteria:[]};
function check({a,j,s},expected=null){
  const before=structuredClone([a,j,s]);
  assert.deepEqual(review(a,j,s),expected);
  assert.deepEqual([a,j,s],before);
}
test('only evidence, no grading or mutation',()=>{
  const f=fixture(); check(f,clean);
  f.c.criteria[0].feedback='Trend “fell”';
  check(f,{reason:'support',criteria:['TA']});
  f.c.report='5 words capped at 5.';
  check(f,{reason:'rationale',criteria:[]});
});
test('invalid snapshots',()=>{
  for(const [path,value] of [
    ['a',null],['j',null],['s',null],['a.enabledMs',0],['a.enabledMs',1.5],
    ['a.createdMs',1],['a.createdMs',2**53],['a.policy','old'],
    ['s.id',''],['s.classId',' '],['s.studentId',null],['s.phase','open'],
    ['s.examId','other'],['s.writingVersion','v'],['s.sections',null],
    ['j.student_id','x'],['j.attempt_id','x'],['j.claim_id',undefined],
    ['j.claim_id','taken'],['j.status','ready'],['j.result.reason','support'],
    ['j.result.criteria',[]],['j.input',null],['j.result.candidate',null],
    ['w.result.band',6],['w.result.status','ready'],['w.answers.essay','other'],
    ['i.essay',' Rose slowly. It was higher.'],['i.wordCount',4],['i.wordCount','5'],
    ['i.writingVersion','x'],['i.figurePolicy.examId','x'],['i.figurePolicy.version','old'],
    ['i.imageSha256','b'.repeat(64)],['c.rubricVersion','x'],['c.figureReview',null],
    ['c.figureReview.status','unknown'],['c.figureReview.imageSha256','b'.repeat(64)],
    ['c.band',5.5],['c.band','6'],['c.criteria.0.band',6.25],['c.criteria.1.code','TA']
  ]){
    const f=fixture(),parts=path.split('.'),key=parts.pop();
    parts.reduce((o,k)=>o[k],f)[key]=value;
    check(f);
  }
});
test('matching but invalid identifiers',()=>{
  for(const id of ['mock-test-k56-ABC','mock-test-k56-'+'a'.repeat(33),'mock-test-k67-a']){
    const f=fixture(); f.a.examId=f.s.examId=f.i.figurePolicy.examId=id; check(f);
  }
  const f=fixture(); f.a.imageSha=f.i.imageSha256=f.c.figureReview.imageSha256='x'; check(f);
  const g=fixture(); g.c.rubricVersion=g.i.rubricVersion=''; check(g);
});
test('floor to half band and recompute hold',()=>{
  const f=fixture();
  f.c.criteria[0].band=5.5; f.j.result.criteria.shift();
  check(f);
  f.c.band=5.5; check(f,clean);
  for(const row of f.c.criteria)row.band=5.5;
  f.j.result.criteria=[]; check(f);
});
test('raw count and normalized hold are independent',()=>{
  const f=fixture();
  const set=tail=>{
    f.i.essay+=' '+tail;
    f.w.answers.essay=' \t'+f.i.essay+'\n';
  };
  set('high '.repeat(69)+'\u2060');
  f.i.wordCount=75; check(f,clean);
  f.i.wordCount=74; check(f);
  set('high'); f.i.wordCount=76; check(f);
});
