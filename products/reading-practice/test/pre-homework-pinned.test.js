import assert from 'node:assert/strict'
import test from 'node:test'
test('Readings 11, 13, 14 keep the initial decision but recheck membership',async()=>{
 const mod=n=>import('../src/'+n)
 const {buildPreHomework,DEEP_SEA_CODE}=await mod('pre-homework.js')
 const {FROZEN_FOOD_CODE}=await mod('frozen-food.js')
 const {code14}=await mod('lesson14-pre.js')
 const pack={version:'demo',contentVersion:'v',vocabulary:[{answer:'A'}],practice:[{answer:'B',evidence:[]}]}
 let active=true,reads=0
 const context={snapshot:async()=>({students:[{public_id:'s',status:'approved',erp_course_class_id:'1',erp_student_contact_id:'2'}],memberships:active?[{erp_course_class_id:'1',erp_student_contact_id:'2',source_state:'active'}]:[]})}
 const config={classes:async()=>new Map([['demo','1']]),pack}
 const pool={query:async()=>({rows:[]})}
 const supportPool={query:async()=>{reads++;return {rows:[{decision:'needs_support'}]}}}
 const gate=buildPreHomework({pool,supportPool,context,pack,activeClasses:new Set(['demo']),lesson14:config,frozenFood:config})
 for(const [i,code] of [DEEP_SEA_CODE,FROZEN_FOOD_CODE,code14].entries()){
 const b={id:'b',code,version:'v',class_id:'1',class_code:'demo',assignment_id:'a',student_ref:'s'}
 assert.equal((await gate.open(b,'standard')).needsSupport,false)
 await gate.gate(b,pool,'standard')
 assert.equal((await gate.open(b,'needs_support')).needsSupport,true)
 await assert.rejects(gate.gate(b,pool,'needs_support'),e=>e.status===409)
 await assert.rejects(gate.answer(b,{},'standard'),e=>e.status===403)
 if(i<2)assert.equal((await gate.answer(b,{item:'v0',answer:'X',version:'demo'},'needs_support')).correct,false)
 const pending=await gate.open(b,'unavailable')
 assert.equal(pending.needsSupport,false)
 await gate.gate(b,pool,'unavailable')
 await assert.rejects(gate.answer(b,{},'unavailable'),e=>e.status===403)
 active=false
 for(const role of ['needs_support','standard','unavailable'])await assert.rejects(gate.open(b,role),e=>e.status===503)
 active=true
 assert.equal(reads,i)
 assert.equal((await gate.open(b)).needsSupport,true)

 }
})
