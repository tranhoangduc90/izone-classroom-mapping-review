import test from 'node:test';
import assert from 'node:assert/strict';
import {teacherReview} from './teacher-review.mjs';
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
function check(name,edit,want=null) {
  test(name,()=>{
    const args=[...fixture(),{classId:'C',studentId:'S',attemptId:'attempt'}];
    edit(args);
    const before=structuredClone(args);
    const actual=teacherReview(...args);
    assert.deepStrictEqual(args,before);
    assert.deepStrictEqual(actual,want);
    if(want) assert.deepStrictEqual(Reflect.ownKeys(actual).sort(),
      ['additional','criteria','reason']);
  });
}

check('supported, no marks',()=>{},
  {reason:'short_high',additional:null,criteria:[]});
check('unrelated quote',([,j])=>{
  j.result.candidate.criteria[0].feedback='Trend “fell sharply”';
},{reason:'short_high',additional:'support',criteria:['TA']});
check('missing feedback',([,j])=>{
  for(const row of j.result.candidate.criteria) delete row.feedback;
},{reason:'short_high',additional:'support',criteria:['TA','CC','LR','GRA']});
for(const field of ['classId','studentId','attemptId']){
  check('wrong '+field,([,,,p])=>p[field]='other');
  check('missing '+field,([,,,p])=>delete p[field]);
}
check('missing selection',args=>args[3]=null);
check('missing state',args=>args[2]=null);
check('released job',([,j])=>j.status='ready');
check('released state',([,,s])=>s.sections.writing.result.status='ready');
check('both released',([,j,s])=>j.status=s.sections.writing.result.status='ready');
check('missing candidate',([,j])=>delete j.result.candidate);
check('missing figure evidence',([,j])=>delete j.result.candidate.figureReview);
for(const p of [{studentId:'S'},{attemptId:'attempt'}]){
  check('null state with '+Object.keys(p)[0],args=>{
    args[2]=null;
    args[3]=p;
  });
}
