import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewCandidate} from './review-candidate.mjs';

function fixture() {
  const essay='Rose slowly. It was higher.';
  const a={examId:'mock-test-k56-future',imageSha:'a'.repeat(64),
    writingVersion:'w',policy:'figure-1',enabledMs:1,createdMs:2};
  const s={id:'attempt',classId:'C',studentId:'S',examId:a.examId,
    phase:'complete',writingVersion:'w',sections:{writing:{
      answers:{essay},result:{status:'review_required'}}}};
  const codes=['TA','CC','LR','GRA'];
  const feedback=['Trend “rose slowly”','Reference “it was”','Comparison “higher”','Verb “was”'];
  const candidate={rubricVersion:'r',figureReview:{status:'reference',imageSha256:a.imageSha},
    band:6,criteria:codes.map((code,i)=>({code,band:6,feedback:feedback[i]}))};
  const j={attempt_id:'attempt',student_id:'S',claim_id:null,status:'review_required',
    input:{essay,wordCount:5,writingVersion:'w',imageSha256:a.imageSha,
      figurePolicy:{version:'figure-1',examId:a.examId},rubricVersion:'r'},
    result:{reason:'short_high',criteria:codes,candidate}};
  return [a,j,s];
}

const ok={reason:null,criteria:[]};
function check(name,edit,want=null) {
  test(name,()=>{
    const args=fixture(),[a,j,s]=args;
    edit(a,j,s,j.input,j.result.candidate,s.sections.writing);
    const before=structuredClone(args);
    const actual=reviewCandidate(...args);
    assert.deepStrictEqual(args,before);
    assert.deepStrictEqual(actual,want);
  });
}
check('supported',()=>{},ok);
check('missing TA support',(a,j,s,i,c)=>c.criteria[0].feedback='Trend “fell sharply”',
  {reason:'support',criteria:['TA']});
check('trim state only',(a,j,s,i,c,w)=>w.answers.essay=' '+i.essay+'\n',ok);
check('raw count, inspector normalizes',(a,j,s,i,c,w)=>{
  i.essay=w.answers.essay=i.essay+' \u200b'.repeat(70);
  i.wordCount=75;
},ok);
check('75 visible words, no short hold',(a,j,s,i,c,w)=>{
  i.essay=w.answers.essay=i.essay+' data'.repeat(70);
  i.wordCount=75;
});
check('floor half-band',(a,j,s,i,c)=>{
  c.criteria[0].band=c.band=5.5;
  j.result.criteria.shift();
},ok);
check('band endpoints',(a,j,s,i,c)=>{
  c.criteria.forEach((r,k)=>r.band=k?9:0);
  c.band=6.5;
  j.result.criteria.shift();
},ok);

for(const [path,value] of [
  ['a.policy','legacy'],['a.enabledMs',0],['a.createdMs',0],
  ['a.createdMs',1],['a.createdMs',2.5],['a.enabledMs',0.5],
  ['a.createdMs',2**53],['s.id','other'],['s.classId',''],
  ['s.studentId','other'],['s.examId','mock-test-k56-other'],
  ['s.phase','open'],['s.writingVersion','x'],['j.claim_id','claim'],
  ['j.status','queued'],['w.result.status','ready'],['w.result.band',6],
  ['w.answers.essay','Other.'],['i.wordCount',4],['i.wordCount','5'],
  ['i.writingVersion','x'],['i.figurePolicy.version','x'],
  ['i.figurePolicy.examId','mock-test-k56-other'],['i.imageSha256','b'.repeat(64)],
  ['c.rubricVersion','x'],['c.figureReview',null],['c.figureReview.status','other'],
  ['c.figureReview.imageSha256','b'.repeat(64)],['j.result.reason','support'],
  ['c.band',6.5],['c.band','6'],['c.criteria.0.code','CC']
]) check(path+' = '+String(value).slice(0,20),(a,j,s,i,c,w)=>{
  const keys=path.split('.'),key=keys.pop();
  keys.reduce((obj,k)=>obj[k],{a,j,s,i,c,w})[key]=value;
});
for(const suffix of ['','A','a-b','a'.repeat(33),'x','a'.repeat(32)])
  check('suffix '+suffix,(a,j,s,i)=>{
    a.examId=s.examId=i.figurePolicy.examId='mock-test-k56-'+suffix;
  },suffix==='x'||suffix.length===32?ok:null);
check('wrong prefix',(a,j,s,i)=>a.examId=s.examId=i.figurePolicy.examId='mock-test-k67-x');
check('empty attempt',(a,j,s)=>j.attempt_id=s.id='');
check('empty student',(a,j,s)=>j.student_id=s.studentId='');
check('empty version',(a,j,s,i)=>a.writingVersion=s.writingVersion=i.writingVersion='');
check('empty rubric',(a,j,s,i,c)=>c.rubricVersion=i.rubricVersion='');
check('empty image',(a,j,s,i,c)=>a.imageSha=i.imageSha256=c.figureReview.imageSha256='');
check('missing reference',(a,j,s,i,c)=>delete c.figureReview);
check('missing criterion',(a,j,s,i,c)=>c.criteria.pop());
check('reordered rows',(a,j,s,i,c)=>c.criteria.reverse());
check('reordered hold',(a,j)=>j.result.criteria.reverse());
for(const band of [-1,9.5,6.25,'6',NaN,Infinity])
  check('criterion '+band,(a,j,s,i,c)=>c.criteria[0].band=band);
check('untrimmed job',(a,j,s,i)=>i.essay=' '+i.essay);
check('blank essay',(a,j,s,i,c,w)=>{i.essay=w.answers.essay='';i.wordCount=0});
check('mixed spaces',(a,j,s,i,c,w)=>{
  i.essay=w.answers.essay=i.essay.replace(' ','  \t');
},ok);
check('missing state result',(a,j,s,i,c,w)=>delete w.result);
check('negative activation',a=>a.enabledMs=-1);
check('created before activation',a=>a.enabledMs=3);
