import {test} from 'node:test';
import assert from 'node:assert/strict';
import {state14,update14,code14} from '../src/lesson14-pre.js';
import {buildPreHomework} from '../src/pre-homework.js';
const ids=['v0','v1','v2','v3','v4','v5','p0','p1','p2','p3'];
const entries=f=>Object.fromEntries(ids.map(k=>[k,f(k)]));
const pack={version:'demo',contentVersion:'one',items:entries(k=>({options:k==='p0'?[]:['YES','NO','NOT GIVEN']})),
 solutions:entries(k=>({answer:({p0:'sample',p1:'NOT GIVEN',p2:'B',p3:'YES'})[k]||'A',missing:k==='p1'?'B':undefined,evidence:[['A1'],['A2','A1']],hints:['one','two'],explanation:'test'})),sentences:{A1:'x',A2:'y',B1:'z'}};
const run=(m,i,n=100)=>update14(pack,m,{op:'op'+(m.rev||0),rev:m.rev||0,version:'demo',...i},n);
const start=run({},{action:'start'});
const respond=(m,item,answer,evidence=[],missing='')=>run(m,{action:'answer',item,answer,evidence,missing});
test('deadline, stale state, no early answers',()=>{
 assert.equal(start.until,900100);
 assert.equal(run(start,{action:'start'},800).until,start.until);
 assert.equal(state14(pack,start,900099).done,false);
 assert.equal(state14(pack,start,900100).expired,true);
 assert.deepEqual(state14(pack,start,100).solved,{});
 assert.equal(run(start,{action:'answer'},900100),start);
 for(const i of [{version:'old'},{rev:0},{op:''},{action:'ack',item:'v0'},{action:'draft',page:'guide',card:0}])assert.throws(()=>run(start,i));
 assert.throws(()=>respond({},'v0','A'));
 assert.throws(()=>respond(start,'v1','A'));
 const draft=run(start,{action:'draft',page:'cards',card:5});
 assert.equal(draft.draft.card,5);
 for(const card of [-1,6,1.1])assert.throws(()=>run(start,{action:'draft',page:'cards',card}));
});
test('repeat, hint, third error, ack',()=>{
 let m=start;
 for(const [i,h] of ['one','two',''].entries()){
  const op='op'+m.rev,rev=m.rev;
  m=respond(m,'v0','B');
  assert.equal(m.errors.v0,i+1);
  assert.ok(m.feedback.v0.endsWith(h));
  assert.equal(run(m,{rev,op,action:'answer',item:'v0',answer:'B',evidence:[],missing:''}),m);
  assert.throws(()=>run(m,{op,rev,action:'start'}));
  const v=state14(pack,m,200);
  assert.equal(!!v.solved.v0,i===2);assert.equal(v.solved.v1,undefined);assert.equal(v.done,false);
  if(i<2)assert.throws(()=>run(m,{action:'ack',item:'v0'}));
 }
 assert.throws(()=>respond(m,'v0','A'));
 assert.deepEqual(run(m,{action:'ack',item:'v0'}).draft,{page:'v0',answer:'B',evidence:[],missing:''});
 assert.equal(run(m,{action:'ack',item:'v0'}).outcome.v0,'reviewed');
});
test('exact evidence, missing field and all ten items',()=>{
 let m=start;
 for(const k of ids.slice(0,6))m=respond(m,k,'A');
 assert.equal(m.outcome.v5,'first');
 assert.throws(()=>run(m,{action:'answer',item:'p0',evidence:['A1']}));
 assert.equal(run(start,{action:'answer',item:'v0',answer:'A'}).outcome.v0,'first');
 assert.equal(respond(start,'v0','B').feedback.v0,'Xem lại đáp án. one');
 for(const e of [[],['A1','A1'],['X']])assert.throws(()=>respond(m,'p0','sample',e));
 m=respond(m,'p0','sample',['A2']);
 assert.equal(m.errors.p0,1);
 m=respond(m,'p0',' SAMPLE ',['A1']);
 assert.equal(m.outcome.p0,'guided');
 assert.throws(()=>respond(m,'p1','NOT GIVEN',['A1']));
 assert.throws(()=>respond(m,'p1','YES',['A1'],'B'));
 assert.equal(respond(m,'p1','NOT GIVEN',['A1'],'C').errors.p1,1);
 m=respond(m,'p1','NOT GIVEN',['A1'],'B');
 m=respond(m,'p2','B',['A1']);
 assert.equal(state14(pack,m,500).done,false);
 assert.equal(respond(m,'p3','NOT GIVEN',['A1']).feedback.p3,'Xem lại đáp án. Dẫn chứng đúng. one');
 for(const e of [['A2'],['B1'],['A1','B1'],['B1','A1','A2']])assert.equal(respond(m,'p3','YES',e).errors.p3,1);
 for(const e of [['A1'],['A1','A2'],['A2','A1']]){
  const v=state14(pack,respond(m,'p3','YES',e),900101);
  assert.equal(v.done,true);assert.equal(v.expired,false);
 }
});
test('only the verified class and support subject is gated',async()=>{
 let decision='standard',marks={},events=[];
 const b={code:code14,class_code:'DEMO',class_id:'1',student_ref:'S',version:'one',assignment_id:'demo'};
 const api=buildPreHomework({pool:{query:async()=>({rows:[{marks}]})},report:e=>events.push(e),supportPool:{query:async()=>({rows:decision==='duplicate'?[{decision:'standard'},{decision:'standard'}]:decision?[{decision}]:[]})},
 frozenFood:{classes:async()=>new Map([['DEMO','1']]),pack:{...pack,vocabulary:[{}],practice:[{}]}},
 lesson14:{classes:async()=>new Map([['DEMO','1']]),pack},context:{snapshot:async()=>({
 students:[{public_id:'S',erp_course_class_id:'1',status:'approved',erp_student_contact_id:'2'}],
 memberships:[{erp_course_class_id:'1',erp_student_contact_id:'2',source_state:'active'}]})}});
 for(decision of ['standard','pending'])assert.deepEqual(await api.open(b),{needsSupport:false});
 for(decision of ['duplicate','other'])await assert.rejects(api.gate(b),{code:'PRE_HOMEWORK_STATUS_UNAVAILABLE'});
 assert.equal(events.at(-1).reason,'classification');
 decision=null;
 assert.deepEqual(await api.open(b),{needsSupport:false});
 assert.equal(events.at(-1).decision,'pending');
 decision='needs_support';
 await assert.rejects(api.gate({...b,code:'67-practice-reading_c20_t3_p1_frozen_food'}),{code:'FROZEN_PRE_HOMEWORK_REQUIRED'});
 assert.equal((await api.open(b)).needsSupport,true);
 await assert.rejects(api.gate(b),e=>e.code==='READING14_PRE_REQUIRED'&&e.message.includes('Buổi 14'));
 marks={until:1,draft:{page:'p0'},errors:{p0:1},feedback:{p0:'example'},outcome:{v1:'guided'},last:'done'};
 const v=await api.open(b);
 for(const k of ['draft','errors','feedback','outcome','last'])assert.deepEqual(v[k],marks[k]);
 assert.equal(v.expired,true);await api.gate(b);
 for(const diff of [{class_id:'2'},{version:'other'},{student_ref:'X'}])await assert.rejects(api.gate({...b,...diff}));
 await api.gate({...b,class_id:'2',class_code:'OTHER'});
});
test('revision and feedback distinguish incomplete, wrong, extra and mixed evidence',()=>{
 let m=start;
 assert.equal(state14(pack,{},0).rev,0);
 assert.equal(state14(pack,m,101).rev,1);
 assert.throws(()=>run(m,{action:'other',item:'v0',answer:'A'}));
 for(const a of ['','  ','C','AA'])assert.throws(()=>respond(m,'v0',a));
 for(const k of ids.slice(0,6))m=respond(m,k,'A');
 for(const a of ['',' '])assert.throws(()=>respond(m,'p0',a,['A1']));
 assert.throws(()=>respond(m,'p0','sample',['A1'],'B'));
 const expected=[
  [['A2'],'Giữ câu đã chọn và tìm thêm.'],
  [['B1'],'Chọn lại dẫn chứng.'],
  [['A1','B1'],'Bỏ bớt dẫn chứng thừa.'],
  [['A2','B1'],'Thay câu chưa phù hợp.']
 ];
 for(const [e,h] of expected){
  let r=m;
  for(const suffix of [' one',' two','']){
   r=respond(r,'p0','sample',e);
   assert.equal(r.feedback.p0,'Đáp án đúng. '+h+suffix);
  }
 }
 assert.equal(respond(m,'p0','wrong',['A1']).feedback.p0,'Xem lại đáp án. Dẫn chứng đúng. one');
 m=respond(m,'p0','sample',['A1']);
 for(const a of ['D','AB',''])assert.throws(()=>respond(m,'p1','NOT GIVEN',['A1'],a));
 assert.throws(()=>respond(m,'p1','not given',['A1'],'B'));
 assert.throws(()=>respond(m,'p1','NO',['A1'],'A'));
});
test('draft boundaries and answer field states',()=>{
 const draft=(m,page,props={})=>run(m,{action:'draft',page,card:0,...props});
 assert.deepEqual(draft(start,'v0').draft,{page:'v0',card:0,answer:'',missing:'',evidence:[]});
 for(const page of ['unknown','v3','p0'])assert.throws(()=>draft(start,page));
 let m=respond(start,'v0','A');
 assert.equal(draft(m,'v0').draft.page,'v0');
 assert.equal(draft(m,'v1').draft.page,'v1');
 assert.throws(()=>draft(m,'guide'));
 for(const k of ids.slice(1,6))m=respond(m,k,'A');
 m=draft(m,'guide');
 assert.equal(m.draft.page,'guide');
 assert.throws(()=>draft(m,'p1'));
 const fields={answer:'abc',evidence:['B1'],missing:'A'};
 assert.deepEqual(draft(m,'p0',fields).draft,{page:'p0',card:0,...fields});
 m=respond(m,'p0','sample',['A1']);
 const action={action:'answer',item:'p1',answer:'NOT GIVEN',evidence:['A1']};
 for(const missing of [undefined,'','E'])assert.throws(()=>run(m,{...action,missing}));
 assert.throws(()=>run(m,{...action,missing:'B',evidence:undefined}));
 assert.throws(()=>run(m,{...action,answer:undefined}));
 assert.throws(()=>run(m,{...action,answer:'YES',missing:'A'}));
 const wrong=run(m,{...action,missing:'A'});
 assert.equal(wrong.feedback.p1,'Đáp án đúng. Dẫn chứng đúng. Xem lại thông tin còn thiếu. one');
 assert.deepEqual(wrong.draft,{page:'p1',answer:'NOT GIVEN',evidence:['A1'],missing:'A'});
 assert.equal(run(m,{...action,missing:'B',evidence:['A2']}).feedback.p1,'Đáp án đúng. Giữ câu đã chọn và tìm thêm. Thông tin thiếu đúng. one');
 assert.equal(run(m,{...action,answer:'YES'}).feedback.p1,'Xem lại đáp án. Dẫn chứng đúng. one');
 m=run(m,{...action,missing:'B'});
 assert.throws(()=>respond(m,'p2','D',['A1']));
 for(const answer of ['A','B','C'])assert.equal(respond(m,'p2',answer,['A1']).draft.answer,answer);
});
