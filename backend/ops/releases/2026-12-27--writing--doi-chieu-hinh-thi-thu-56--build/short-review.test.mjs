import test from 'node:test';
import assert from 'node:assert/strict';
import {publication,publicWriting} from './short-review.mjs';
const a={policy:'figure-1',examId:'demo',writingVersion:'w'};
const input={writingVersion:'w',essay:'Rose slowly. It was higher.',figurePolicy:{version:'figure-1',examId:'demo'}};
const result={band:5.5,criteria:['TA','CC','LR','GRA'].map((code,i)=>({code,band:5.5,feedback:['Trend','Reference','Comparison','Verb'][i]+' “'+['rose slowly','it was','higher','was'][i]+'”'}))};
const run=(i={},r=result)=>publication(a,{...input,...i},'ready',r);
function held(x,reason,criteria=[]){
 assert.equal(x.status,'review_required');assert.equal(x.result.reason,reason);
 assert.deepEqual(x.result.criteria,criteria);
 assert.deepEqual(publicWriting(x.status,x.result),{status:'review_required'});
}
test('only new ready jobs',()=>{
 for(const alloc of [null,{policy:'legacy'}]) assert.deepEqual(publication(alloc,{},'ready',result),{status:'ready',result});
 for(const status of ['queued','review_required'])assert.deepEqual(publication(a,{},status,null),{status,result:null});
 for(const i of [{figurePolicy:null},{figurePolicy:{...input.figurePolicy,version:'old'}},{figurePolicy:{...input.figurePolicy,examId:'other'}},{writingVersion:'old'},{essay:null},{essay:'\u200b'}])held(run(i),'source');
 assert.deepEqual(run(),{status:'ready',result});
 assert.deepEqual(publicWriting('ready',result),{status:'ready',grading:result});
});
test('nonblank is never converted into zero and no partial words',()=>{
 const blank={band:0,blank:true,criteria:[]};
 assert.deepEqual(run({essay:''},blank),{status:'ready',result:blank});
 for(const b of [result,{...blank,blank:false},{...blank,band:6}])held(run({essay:''},b),'source');
 for(const criteria of [undefined,null,{length:0},[{code:'TA',band:6}],[{code:'LR',band:0}]]){
  held(run({essay:''},{...blank,criteria}),'source');
 }
 held(run({},blank),'source');held(run({},{}),'source');
 held(run({essay:'\u200b'},blank),'source');
 held(run({essay:''},null),'source');
 held(run({},null),'source');
 held(run({essay:'roses slowly. It was higher.'}),'support',['TA']);
 held(run({essay:'arose slowly. It was higher.'}),'support',['TA']);
 assert.equal(run({essay:'arose rose slowly. It was higher.'}).status,'ready');
});
test('four reasons and correct quote per criterion, no score change',()=>{
 const copy=structuredClone(result);
 copy.criteria[2].feedback='demo';
 held(run({},copy),'support',['LR']);
 assert.equal(run({},copy).result.candidate,copy);
 copy.criteria[2].components=[{feedback:'Use "higher" for the comparison.'}];
 assert.equal(run({},copy).status,'ready');
 for(const x of ['“rose”','“88” correct','demo','“roses” good']){
  const c=structuredClone(result);c.criteria[0].feedback=x;held(run({},c),'support',['TA']);
 }
 const repeated=structuredClone(result);
 for(const row of repeated.criteria)row.feedback=row.code+' word “rose”';
 held(run({},repeated),'repeated');
 const same=structuredClone(result);
 same.criteria[0].feedback='Reference “rose slowly”';held(run({},same),'repeated');
});
test('scope at the task requirement and padded whitespace',()=>{
 const r={...result,criteria:result.criteria.map(x=>({...x,feedback:'demo'}))};
 const short='word '.repeat(149);
 for(const essay of [short,' '+short+'  \n\t',short+'\u200b','only eight words here and a very high score']){
  held(run({essay},r),'support',['TA','CC','LR','GRA']);
 }
 assert.deepEqual(run({essay:short+'word'},r),{status:'ready',result:r});
});
test('quoting four fragments of one sentence is not independent support',()=>{
 held(run({essay:'Rose slowly and it was higher.'}),'scope');
 held(run({essay:'Rose slowly. Rose slowly. Rose slowly.'}),'support',['CC','LR','GRA']);
 held(run({essay:'Rose slowly. It was higher. It was higher too.'}),'scope');
 const c=structuredClone(result);c.criteria[1].feedback='This “it” is clear';
 held(run({},c),'scope');
 const original=structuredClone(result);
 const x=run({essay:'Rose slowly by 0.5%. It was higher.'});
 assert.deepEqual(x,{status:'ready',result:original});
 assert.deepEqual(result,original);
});

test('flag an explicit word cap without raising or lowering the stored proposal',()=>{
 const r=structuredClone(result);
 r.criteria[2].feedback+=' Điểm bị giới hạn ở Band 5 do bài viết chỉ có 87 từ.';
 const h=run({},r);
 held(h,'rationale',['LR']);assert.deepEqual(h.result.candidate,r);
 r.criteria[2].feedback='Từ “higher” so sánh đúng. Bài thiếu từ nhưng không tự đặt trần.';
 assert.equal(run({},r).status,'ready');
});
test('quoted evidence survives typography; apostrophes are not quotation marks',()=>{
 for (const [left,right] of [['‘','’'],["'","'"],['«','»']]) {
   const c=structuredClone(result);
   c.criteria[0].feedback='Trend '+left+'rose slowly'+right+' is clear';
   const copy=structuredClone(c);
   assert.deepEqual(run({},c),{status:'ready',result:copy});
   c.criteria[0].feedback='Trend '+left+'rose slowly elsewhere'+right+' is clear';
   held(run({},c),'support',['TA']);
 }
 for(const bad of ["x'rose slowly'y","‘rose slowly'","‘rose slowly","'rose slowly'x","x'rose slowly'","the learner’s response isn’t complete"]){
   const c=structuredClone(result);c.criteria[0].feedback=bad;
   held(run({},c),'support',['TA']);
 }
});
test('four copied comments do not support a high band by changing headings',()=>{
 const r=structuredClone(result);
 for (const [i,row] of r.criteria.entries()){
  row.feedback=row.code+' '+(i+1)+': Good! '+row.feedback.slice(row.feedback.indexOf('“'));
 }
 held(run({},r),'repeated');
 for (const row of r.criteria) row.feedback=row.code+' '+row.feedback.slice(row.feedback.indexOf('“'));
 held(run({},r),'support',['TA','CC','LR','GRA']);
});
test('formatting and punctuation alone cannot distinguish copied explanations',()=>{
 for(const pair of [['Good“rose slowly”point','Good point “it was”'],
  ['Good... point “rose slowly”','Good point “it was”'],
  ['Good point “rose slowly”','CC: Good point “it was”']]){
  const r=structuredClone(result);
  [r.criteria[0].feedback,r.criteria[1].feedback]=pair;
  held(run({},r),'repeated');
 }
 const r=structuredClone(result);
 r.criteria[0].feedback='A part “rose slowly”';
 r.criteria[1].feedback='Apart “it was”';
 assert.equal(run({},r).status,'ready');
});
test('a label joined to Vietnamese text must not fuse the surrounding words',()=>{
 const r=structuredClone(result);
 r.criteria[0].feedback='Tiêu chíTAđạt “rose slowly”';
 r.criteria[1].feedback='Tiêu chí đạt “it was”';
 held(run({},r),'repeated');
});

test('short high scores stay internal even when every citation is exact',()=>{
 const high=structuredClone(result);
 high.band=6;
 for (const c of high.criteria) c.band=6;
 const codes=['TA','CC','LR','GRA'];
 const h=run({},high);
 held(h,'short_high',codes);
 assert.deepEqual(h.result.candidate,high);
 const padded=n=>({essay:'  '+input.essay+'\t'+'extra '.repeat(n-5)+' \n'});
 for(const n of [74,75,76]){
  for(const key of [...codes,'task']){
   const r=structuredClone(result);
   if(key==='task')r.band=6;
   else r.criteria.find(c=>c.code===key).band=6;
   const x=run(padded(n),r);
   if(n<75) held(x,'short_high',key==='task'?[]:[key]);
   else assert.deepEqual(x,{status:'ready',result:r});
  }
 }
 assert.deepEqual(run(padded(74)),{status:'ready',result});
 held(run(padded(74),{...high,band:7}),'short_high',codes);
 assert.deepEqual(publication(null,input,'ready',high),{status:'ready',result:high});
});

test('word joiner cannot complete a word and overall caps do not name a criterion',()=>{
 const essay='Rose slowly. It was higher. '+'high '.repeat(69);
 held(run({essay:essay+'\u2060'},{...result,band:6}),'short_high');
 held(run({essay:essay+'high'},{...result,report:'75 words capped at 5.'}),'rationale');
});
