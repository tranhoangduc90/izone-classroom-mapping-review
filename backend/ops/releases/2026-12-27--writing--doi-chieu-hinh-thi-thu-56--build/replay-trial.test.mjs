import assert from 'node:assert/strict';
import test from 'node:test';
import {recoverable} from './replay-trial.mjs';

function sample(){
 const a={examId:'new',policy:'figure-1',writingVersion:'v',imageSha:'hash'};
 const essay='Overall, access rose in both countries, although B grew faster than A. In 2013, the percentage in A stood at about 35%, while B recorded roughly 30%. By 2014, B had reached about 50%, compared with just 40% in A. This change reversed their positions. The lines crossed between the two years at a level below 40%. In contrast, the increase in A over the same period was only about five percentage points. B therefore made a much larger gain over this short interval in the chart.';
 const w={answers:{essay},result:{status:'review_required'}};
 const s={examId:'new',phase:'complete',id:'a',studentId:'student',writingVersion:'v',sections:{writing:w}};
 const input={essay,wordCount:87,figurePolicy:{version:'figure-1',examId:'new'},writingVersion:'v',imageSha256:'hash',rubricVersion:'r'};
 const criteria=['TA','CC','LR','GRA'].map((code,i)=>({code,band:6,feedback:({TA:'So sánh ‘B grew faster than A’ nêu xu hướng nhưng thiếu nước còn lại.',CC:'‘This change’ nối kết quả vừa miêu tả với câu tiếp theo.',LR:'‘reversed their positions’ diễn đạt sự đảo thứ tự.',GRA:'‘while B recorded roughly 30%’ dùng mệnh đề phụ để đối chiếu.'})[code]}));
 const candidate={criteria,band:6,rubricVersion:'r',figureReview:{status:'reference',imageSha256:'hash'}};
 const j={student_id:'student',attempt_id:'a',input,claim_id:null,status:'review_required',result:{reason:'support',candidate}};
 return {a,j,s,w,input,candidate,criteria};
}
test('read stored proposal only, no inferred new score',()=>{
 const {a,j,s,candidate}=sample();
 assert.equal(recoverable(a,j,s),candidate);
});
test('stale references, claims and different reasons stay held',()=>{
 for(const [part,key,value] of [
 ['j','result',null],['input','imageSha256','wrong'],['a','policy','legacy'],['a','imageSha','new'],['j','status','ready'],['j','claim_id','x'],
 ['s','id','b'],['s','examId','old'],['s','studentId','other'],['s','writingVersion','v2'],
 ['s','phase','writing'],['w','result',{status:'review_required',grading:{band:7}}],
 ['w','answers',{essay:'Different text'}],['w','answers',null],
 ['input','wordCount',2],['input','rubricVersion','v2'],['input','writingVersion','old'],
 ['candidate','band',8],['candidate','figureReview',null],
 ['candidate','figureReview',{status:'reference',imageSha256:'other'}],['candidate','criteria',[]]
 ]){
  const x=sample();x[part][key]=value;
  assert.equal(recoverable(x.a,x.j,x.s),null,part+'.'+key);
 }
 for(const reason of ['source','repeated','scope','rationale']){
  const {a,j,s}=sample();j.result.reason=reason;assert.equal(recoverable(a,j,s),null);
 }
});
test('invalid criterion, unsupported quote or inconsistent proposal stays held',()=>{
 for(const changes of [{code:'CC'},{band:9.5},{band:-0.5},{band:5.9},{band:8},{band:'6'},{feedback:'‘Sales fell’ is not in the answer'}]){
  const {a,j,s,criteria}=sample();
  Object.assign(criteria[0],changes);assert.equal(recoverable(a,j,s),null);
 }
});
test('trim outer whitespace exactly as at submission',()=>{
 const {a,j,s,w,candidate}=sample();
 w.answers.essay='  '+w.answers.essay+'\n';
 assert.equal(recoverable(a,j,s),candidate);
});
