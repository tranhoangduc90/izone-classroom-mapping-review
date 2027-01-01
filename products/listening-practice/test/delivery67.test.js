import {createHash as cryptoHash} from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
test('Practice keeps the first decision and requires a verified copy',async ctx=>{
 const saved={...process.env}
 ctx.after(()=>{for(const name of ['K67_DELIVERY_RULES','K67_NEW_SCOPES']){if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name]}})
 const {evidence,practiceEntry}=await import('../src/practice-delivery.mjs')
 const now=Date.parse('2027-01-01T01:00:00Z'),t=new Date(now).toISOString()
 const pack={id:'R14',version:'v1',code:'sample'},lib={match:()=>pack}
 const rule={...pack,revision:1,mode:'live',from:t}
 const set=extra=>process.env.K67_DELIVERY_RULES=JSON.stringify({R14:{...rule,...extra}})
 const proof={classId:'400',studentRef:'learner',documentId:'doc',tabId:'tab',code:'sample',courseId:'800',courseWorkId:'900',submissionId:'sub',googleUserId:'100',verifiedAt:t}
 const b={...pack,id:'binding',content_id:'content',class_id:'400',student_ref:'learner',assignment_id:'asg',assignment_status:'open',cta_verified_at:t,confirmed_link:true,document_id:null,owner_proof:{mode:'shared',homework:proof}}
 const store=new Map()
 const db={query:async(sql,[key,s])=>{
  if(sql.startsWith('INSERT')){
   if(store.has(key))return {rows:[]}
   store.set(key,s)
  }
  return {rows:store.has(key)?[{state:store.get(key)}]:[]}
 }}
 let calls=0
 const open=(x,reader=async()=>{calls++;return 'needs_support'})=>practiceEntry(db,x,lib,reader,now,{enter:true})
 process.env.K67_NEW_SCOPES='[]'
 set({})
 const both=await Promise.all([open(b),open(b)])
 assert(both.every(a=>a.pack===pack));assert.equal(store.size,1)
 set({mode:'halt'})
 assert.equal((await open(b)).pack,pack)
 assert.equal((await open({...b,id:'other'})).reason,'disabled')
 assert.equal(calls,2)
 set({})
 const missing={...b,id:'no-assignment',assignment_id:null}
 assert.equal(evidence(missing,now).reason,'binding')
 const priorCount=store.size
 await assert.rejects(open(missing),e=>e.code==='RELOAD_SUPPORT')
 assert.equal(store.size,priorCount)
 for(const [i,extra] of [{owner_proof:{mode:'shared'}},{student_ref:'other'},{class_id:'401'},{confirmed_link:false},{document_id:'wrong'}].entries()){
  assert.equal((await open({...b,id:'bad'+i,...extra})).pack,null)
 }
 assert.equal(calls,2)
 const native={...b,id:'native',class_id:null,assignment_id:null,classroom_delivery_id:'issue',classroom_course_id:'800',classroom_coursework_id:'900',classroom_google_user_id:'100',classroom_submission_id:'sub',document_id:'doc',tab_id:'tab',template_document_id:'original',classroom_cta_boundary:'bound',classroom_cta_revision:'rev',owner_proof:{mode:'classroom'}}
 assert.equal((await open({...native,classroom_release_at:new Date(now+1)})).reason,'closed')
 assert.equal((await open({...native,classroom_release_at:t})).pack,pack)
 assert.equal((await open({...native,assignment_status:'closed'})).reason,'closed')
 process.env.K67_NEW_SCOPES=JSON.stringify([['R14','v1','assignment','400','asg']])
 set({disabled:[evidence(b,now).key]})
 assert.equal((await open({...b,id:'stop'})).reason,'disabled')
 set({})
 assert.equal((await open({...b,id:'unknown'},async()=>{throw Error('classification')})).reason,'classification_unavailable')
 assert.equal((await open({...b,id:'unknown'})).pack,null)
 assert.equal((await open({...b,id:'pending'},async()=>'pending')).reason,'pending')
 assert.equal((await open({...b,id:'newer',cta_verified_at:new Date(now+1).toISOString()})).reason,'missing_link')
 set({mode:'halt',from:new Date(now+1).toISOString()})
 assert.equal((await open({...b,id:'before'})).reason,'disabled')
 delete process.env.K67_DELIVERY_RULES
 assert.equal((await open(b)).decision,'needs_support')
 assert.equal((await open({...b,id:'stop'})).pack,null)
 const hash=x=>cryptoHash('sha256').update(JSON.stringify(x)).digest('hex')
 const reason=x=>evidence(x,now).reason
 const fixed={...b,owner_proof:proof,document_id:'doc',tab_id:'tab',source_course_id:'800',source_work_id:'900'}
 assert.equal(reason(fixed),'verified')
 for(const field of ['document_id','tab_id','source_course_id','source_work_id'])assert.equal(reason({...fixed,[field]:'x'}),'owner')
 for(const x of [{fixtureOnly:true},{code:'x'},{verifiedAt:'x'},{verifiedAt:new Date(now+1)},...['submissionId','googleUserId','documentId','tabId'].map(k=>({[k]:' '}))])
  assert.equal(reason({...fixed,owner_proof:{...proof,...x}}),'copy')
 assert.equal(evidence(fixed,now).receipt.proof,hash(['binding','learner','100','sub','doc','tab',undefined]))
 assert.equal(evidence(native,now).receipt.proof,hash(['native','learner','100','sub','doc','tab','bound','rev']))
 for(const field of ['classroom_google_user_id','classroom_submission_id','document_id','tab_id','template_document_id','classroom_cta_boundary','classroom_cta_revision','owner_proof'])assert.equal(reason({...native,[field]:null}),'copy')
 assert.equal(reason({...native,template_document_id:'doc'}),'copy')
 assert.equal(reason({...native,owner_proof:{mode:'wrong'}}),'copy')
 assert(store.has(hash(['binding','asg','learner','entry',1,pack.code,pack.version,'k67-dec26-r1'])))
 assert(store.has(hash(['native','issue','learner','entry',1,pack.code,pack.version,'k67-dec26-r1'])))
 let index=0
 const fresh=()=>({...b,id:'fresh'+index++})
 for(const extra of [{mode:'bad'},{from:''},{revision:0},{revision:1.5},{include:'a'},{disabled:'a'},{include:['a',' ']},{disabled:['a',' ']}]){
  set(extra)
  assert.equal((await open(fresh())).reason,'configuration')
 }
 for(const x of [{code:'bad'},{version:'bad'}]){
  set(x)
  assert.equal((await open(fresh())).reason,'version')
 }
 set({})
 assert.equal((await open(fresh(),async()=>'standard')).decision,'standard')
 assert.equal((await open(fresh(),async()=>'pending')).decision,undefined)
 assert.deepEqual(await practiceEntry(db,fresh(),lib,null,now,{}),{pack})
 const previous={from:new Date(now+1).toISOString()},key=evidence(b,now).key
 set(previous)
 assert.equal((await open(fresh())).pinned,undefined)
 set({...previous,include:[key]})
 assert.equal((await open(fresh())).pinned,true)
 set({...previous,disabled:[key]})
 assert.equal((await open(fresh())).reason,'disabled')
 set({mode:'observe'})
 assert.equal((await open(fresh())).pinned,undefined)
 delete process.env.K67_DELIVERY_RULES
 assert.equal(reason({...b,confirmed_link:false}),'missing_link')
 const broken={...b,owner_proof:{mode:'shared',homework:{courseId:'800',courseWorkId:'900'}}}
 assert.equal(reason(broken),'copy')
 set({})
 assert.deepEqual(await practiceEntry(db,{...fresh(),confirmed_link:false},lib,null,now,{}),{pack:null})
 const dbCheck={query:async sql=>{assert.equal(sql,'SELECT state FROM k67_support_progress WHERE scope=$1');return {rows:[]}}}
 await practiceEntry(dbCheck,fresh(),lib,null,now,{})
 const messages=[],savedLog=console.info
 set({mode:'observe'})
 try{console.info=x=>messages.push(JSON.parse(x));await open(fresh())}finally{console.info=savedLog}
 assert.equal(messages[0].event,'k67_delivery_observed')
 delete process.env.K67_DELIVERY_RULES
})
