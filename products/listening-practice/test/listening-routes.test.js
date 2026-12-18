import test from 'node:test';
import assert from 'node:assert/strict';
import {FULL,SHORT,VERSION,AUDIO,freezeRoute,materialFor,lessonForAttempt} from '../src/listening-routes.js';
import {buildListeningPreparation} from '../src/listening-preparation.js';
import {emptyDraft,grade,validateSnapshot,statusMessage,issueLease,checkpoint} from '../src/domain.js';

// Synthetic test only. Lesson, learner data and grading content are not packaged here.
function variant(){
 const b={code:FULL,version:VERSION};
 const lesson=lessonForAttempt(b);
 const groups=lesson.groups.map(group=>({...group,
  ...(group.id.startsWith('p3-pair')?{answerMode:'unordered-pair'}:{}),
  questions:Array.from({length:group.end-group.start+1},(_,i)=>({n:i+group.start}))}));
 const key=Object.fromEntries(lesson.questionIds.map(n=>[n,n>=21&&n<=24?['B','C']:['A']]));
 return {...b,definition:{lesson,groups,authored:true,mcq:[],audio:{sha256:'07ae42b9617bf4e2885f54fddd2b681b890e83db46a909d958b2f349c6069476',durationMs:lesson.audioMs}},
  answer_key:key,explanations:{entries:key,passage:{P1:'First',P2:'Second',P3:'Third',P4:'Fourth'}}};
}

test('Buổi 15 · một bài, hai thang điểm, giữ số câu và các cặp chọn hai',()=>{
 const b=variant(),short=materialFor(b,{code:SHORT});
 assert.equal(materialFor(b,{}),b);
 assert.equal(lessonForAttempt(b,{}).totalMs,1735060);
 const l=short.definition.lesson;
 assert.equal(l.code,FULL);assert.equal(l.questionIds.length,20);
 assert.equal(l.questionIds[0],'21');assert.equal(l.questionIds.at(-1),'40');
 assert.deepEqual(l.parts.map(p=>[p.startMs,p.endMs]),[[0,414235],[414235,880090]]);
 assert.equal(l.totalMs,1000090);assert.equal(l.readAheadMs,30000);
 assert.equal(short.definition.audio.sha256,AUDIO);
 assert.deepEqual(Object.keys(short.explanations.passage),['P3','P4']);
 assert.deepEqual(Object.keys(short.answer_key),l.questionIds);
 assert.deepEqual(Object.keys(short.explanations.entries),l.questionIds);
 const all=Object.fromEntries(b.definition.lesson.questionIds.map(n=>[n,'A']));
 Object.assign(all,{21:'C',22:'B',23:'C',24:'B'});
 for(const [answers,total] of [[{},0],[all,20],[{...all,22:'C'},19],[{21:'C'},1]]){
  const result=grade(answers,short.answer_key,SHORT,short.definition);
  assert.equal(result.score,total);assert.equal(result.rows.length,20);
 }
 for(const n of [16,17,18,19,20,27,28,29,30,38,39,40])delete all[n];
 const result=grade(all,short.answer_key,SHORT,short.definition);
 assert.equal(result.score,13);assert.equal(grade(all,b.answer_key,FULL,b.definition).score,28);
 assert.match(statusMessage({no:1,status:'submitted',finalScore:13,result},1),/13\/20/);
 assert.equal(b.definition.lesson.parts.length,4);
});
test('Đọc trước theo vị trí phát, chặn câu ngoài phạm vi và khôi phục ở giây 12',()=>{
 const d=emptyDraft(SHORT);
 assert.equal(d.activeQuestion,21);
 for(const bad of [{answers:{1:'A'}},{flags:[20]},{activeQuestion:31},{answers:{31:'yes'}}])
   assert.throws(()=>validateSnapshot({...d,...bad},SHORT),{code:'INVALID_DRAFT'});
 const a={code:SHORT,phase:'listening',usedMs:0,draft:d};
 const lease=issueLease(a,'demo',0);a.lease.activated=true;
 for(const second of [4,8,12])checkpoint(a,{...d,sequence:second,audioPosition:second,activeMs:second*1000},lease,second*1000);
 assert.equal(a.usedMs,12000);
 const next=issueLease(a,'demo-2',3600000);
 a.lease.activated=true;
 checkpoint(a,{...a.draft,sequence:13,activeMs:0},next,3600500);
 assert.equal(a.usedMs,12000);
 assert.throws(()=>checkpoint(a,{...a.draft,sequence:14,activeMs:500,audioPosition:32},next,3600900),{code:'AUDIO_POSITION_INVALID'});
 assert.throws(()=>checkpoint(a,{...a.draft,sequence:14,activeMs:500},lease,3600900),{code:'LEASE_LOST'});
});
function preparation(flags={}){
 let now=0,decision='needs_support',enabled='on',mapped=true;
 const pack={miniGroup:{options:[...'ABCDEF'].map(value=>({value,text:value}))},version:'fixture',cards:Array.from({length:4},()=>({phrase:'test card',prompt:'Fill it',choices:['a','b','c'],hints:['yes','try','again'],correct:0})),
  files:Object.fromEntries(['0','1','2','3','cycling'].map(n=>[n,{sha256:n}])),keyMini:'BCDE',why:['a','b','c','d'],clue:['1','2','3','4'],edges:[0,1,2,3,4]};
 const context={snapshot:async()=>({students:[{public_id:'A',erp_course_class_id:'1',erp_student_contact_id:'2',status:'approved'}],
   memberships:[{erp_course_class_id:'1',erp_student_contact_id:'2',source_state:'active'}]})};
 const supportPool={query:async(sql,values)=>{
   assert.match(sql,/assessment_support.k67_effective_classification/);assert.deepEqual(values,['1','2']);
   if(decision==='offline')throw Error('offline');
   return {rows:decision?[{decision}]:[]};
 }};
 const mappingAuthority={learner:async()=>({state:mapped?'mapped':'review',classId:'1',studentRef:'A'})};
 const p=buildListeningPreparation({context,release:()=>flags,clock:()=>now,supportPool,mappingAuthority,pack,media:id=>id,mode:()=>enabled,log:()=>{}});
 const b={id:'b',student_ref:'A',class_id:'1',assignment_id:'x',content_id:'v',code:FULL,version:VERSION},state={};
 const step=(action,args={})=>p.step(b,state,{action,guided:true,revision:state.listeningPre?.revision||0,...args});
 return {b,state,p,step,advance:ms=>now+=ms,decide:x=>decision=x,mode:v=>enabled=v,unmap:()=>mapped=false};
}
test('Hai vòng theo thứ tự, giữ câu đúng, gửi lặp, không công khai khóa, Reset giữ tiến độ',async()=>{
 const {b,state,p,step}=preparation();
 await assert.rejects(p.authorize(b,state,'parts34'),{code:'STUDY_REQUIRED'});
 await assert.rejects(step('mini'),{code:'STUDY_STEP'});
 const first=await step('start');assert(!first.phrase&&!first.keyMini);
 for(let n=0;n<4;n++){
   await step('heard');await step('heard');await step('compare',{text:''});await step('heard');
   await step('meaning');assert.equal((await step('pick',{choice:1})).correct,false);
   await assert.rejects(step('next'),{code:'STUDY_STEP'});
   assert.equal((await step('pick',{choice:0})).correct,true);await step('next');
 }
 await step('mini');const v=await step('check',{answers:[...'BCDA']});
 assert.equal(v.score,3);await assert.rejects(step('summary'),{code:'STUDY_STEP'});
 assert.equal((await step('check',{answers:[...'AAAE']})).score,4);
 assert.equal((await step('check',{answers:[...'AAAA'],revision:v.revision})).resynced,true);
 await step('summary');await step('finish',{marks:[0]});
 assert.equal(await p.authorize(b,state,'parts34'),SHORT);assert.equal(await p.authorize(b,state,'parts34'),SHORT);
 await assert.rejects(p.authorize({...b,assignment_id:'other'},state,'parts34'),{code:'STUDY_REQUIRED'});
});
test('Nguồn nhãn, Classroom, đổi lộ trình và ngoại lệ hết giờ',async()=>{
 const {b,state,p,step,advance,decide,mode,unmap}=preparation();
 for(const decision of ['standard','pending',null]){decide(decision);assert.equal(await p.authorize(b,state,'full'),FULL);}
 decide('offline');await assert.rejects(step('inspect'),{code:'READINESS_UNAVAILABLE'});
 decide('needs_support');await assert.rejects(p.authorize(b,state,'full'),{code:'ROUTE_CHANGED'});
 await step('start');advance(900000);const v=await step('inspect');
 assert(v.expired);assert.equal(v.score,0);assert.equal(await p.authorize(b,state,'parts34'),SHORT);
 b.classroom_delivery_id='demo';unmap();await assert.rejects(step('inspect'),{code:'READINESS_UNAVAILABLE'});
 mode('hold');await assert.rejects(p.authorize(b,state,'full'),{code:'NEW_ATTEMPTS_PAUSED'});
});

test('Hai lộ trình mới giữ 120 giây rà, không tính chờ phát hay cấp lại thời gian khi tiếp tục',()=>{
 for(const code of [SHORT,FULL]){
  const b=variant(),a={code,phase:'listening',usedMs:0,draft:emptyDraft(code)};
  freezeRoute(a,b);
  const duration=a.route.audioMs;
  let time=0,seq=0;
  const lease=issueLease(a,'tab1',time);a.lease.activated=true;
  for(let ms=4000;ms<duration;ms+=4000){
   time+=4800;
   checkpoint(a,{...a.draft,audioPosition:ms/1000,sequence:++seq,activeMs:ms},lease,time);
   assert.equal(a.usedMs,ms);
  }
  time+=5000;
  checkpoint(a,{...a.draft,phase:'review',audioPosition:duration/1000,sequence:++seq,activeMs:duration},lease,time);
  assert.equal(a.route.totalMs-a.usedMs,120000);
  for(let ms=5000;ms<=75000;ms+=5000){
   time+=5000;checkpoint(a,{...a.draft,sequence:++seq,activeMs:duration+ms},lease,time);
  }
  assert.equal(a.route.totalMs-a.usedMs,45000);
  time+=270000;
  const other=issueLease(a,'tab2',time);a.lease.activated=true;
  for(let ms=5000;ms<=45000;ms+=5000){
   time+=5000;checkpoint(a,{...a.draft,sequence:++seq,activeMs:ms},other,time);
  }
  assert.equal(a.usedMs,code===SHORT?1000090:1735060);
 }
});
const toMini=async t=>{
 await t.step('start');
 for(let n=0;n<4;n++){
  for(const k of ['heard','compare','heard','meaning'])await t.step(k);
  await t.step('pick',{choice:0});await t.step('next');
 }
 return t.step('mini');
};
const heardAll={audioHash:'cycling',listened:[[0,4]]};
test('Nghe bù, bảo toàn phần đã nghe, chấm từng câu và cho xác nhận',async()=>{
 const flags={guided:true},t=preparation(flags);
 const {p,step,state,b}=t;
 assert.equal((await step('inspect')).guided,true);
 await toMini(t);
 flags.guided=false;
 await assert.rejects(step('check',{guided:false}),{code:'RELOAD_REQUIRED'});
 const answers=[...'ACDA'];
 const tryCheck=args=>step('check',{answers,...args});
 await assert.rejects(tryCheck({}));
 await assert.rejects(tryCheck({listened:[[0,4]],audioHash:'other'}));
 await assert.rejects(tryCheck({listened:[[0,4.2]],audioHash:'cycling'}));
 const d=await step('draft',{answers,audioHash:'cycling',listened:[[0,1],[0,1],[3,4]]});
 assert(!d.enough);
 assert((await step('draft',{answers,revision:0})).resynced);
 await assert.rejects(tryCheck({seek:4}));
 const first=await tryCheck({audioHash:'cycling',listened:[[1,3]]});
 assert(first.enough&&first.feedback[0].misses===1&&!first.feedback[0].answer&&!first.feedback[0].quote);
 await assert.rejects(tryCheck({}));
 await assert.rejects(tryCheck({answers:[...'BCDE']}));
 const second=await tryCheck({answers:[...'CCDA']});
 assert(second.feedback[0].quote&&!second.feedback[0].answer);
 const last=await tryCheck({answers:[...'DCDA']});
 assert(last.feedback[0].answer&&!last.complete);
 assert.equal(last.feedback[3].misses,1);
 await assert.rejects(step('summary'));
 await assert.rejects(step('ack',{answers:last.answers,item:3}));
 const seen=await step('ack',{answers:last.answers,item:0});
 assert(seen.feedback[0].seen);
 assert((await step('ack',{answers:last.answers,item:0,revision:last.revision})).resynced);
 const done=await tryCheck({answers:[...'DCDE']});
 assert.equal(done.score,3);assert.equal(done.complete,true);
 assert.deepEqual(done.feedback.map(x=>x.outcome),['Đã xem giải thích','Tự làm đúng','Tự làm đúng','Đúng sau gợi ý']);
 t.advance(900001);
 assert(!(await step('summary')).expired);
 await step('finish');assert.equal(await p.authorize(b,state,'parts34'),SHORT);
});
test('Đã mở theo luật cũ, tắt mở lại và hết giờ lúc chờ xác nhận',async()=>{
 const flags={},old=preparation(flags);
 await toMini(old);flags.guided=true;
 assert.equal((await old.step('inspect')).guided,false);
 assert.equal((await old.step('check',{answers:[...'BCDE']})).score,4);
 const t=preparation(flags);await toMini(t);
 for(const a of ['ACDE','CCDE','DCDE'])await t.step('check',{answers:[...a],...heardAll});
 t.advance(900005);
 const r=await t.step('ack',{item:0,answers:[...'DCDE']});
 assert(r.expired&&!r.complete&&r.resynced);
 assert.equal(r.cards.filter(x=>x.outcome==='Chưa hoàn thành').length,1);
 assert.equal(await t.p.authorize(t.b,t.state,'parts34'),SHORT);
 const t2=preparation(flags);await toMini(t2);
 let answers=[...'AAAA'];
 await t2.step('check',{answers,...heardAll});
 for(let j=0;j<4;j++){
  for(const v of ['F','A']){answers[j]=v;await t2.step('check',{answers:[...answers]});}
  await t2.step('ack',{answers:[...answers],item:j});
 }
 const all=await t2.step('summary');assert.equal(all.score,0);assert(all.complete);
});
