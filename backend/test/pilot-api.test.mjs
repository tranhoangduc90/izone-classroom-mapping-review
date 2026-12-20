import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {z} from 'zod';
import {mountDrafts} from '../src/speaking-drafts.js';
for(const schema of ['speaking_homework','speaking_independent'])test('draft ownership, stale writes and receipt '+schema,async()=>{
 const app=express();app.use(express.json());
 const rows=new Map();
 const pool={async query(q,b){
   assert.ok(q.includes(schema+'.chat_draft'));
   const k=JSON.stringify(b.slice(0,3)),old=rows.get(k);
   if(q.startsWith('SELECT'))return {rows:old?[old]:[]};
   if(q.startsWith('INSERT')?old:old?.version!==b[5])return {rows:[]};
   const row={links:b[3],saved:b[4],version:(old?.version||0)+1};rows.set(k,row);return {rows:[row]};
 }};
 const service={open:async({accessToken:t})=>({workUnitId:schema==='speaking_independent'?t:null,assignment:{documentId:t},receipt:t==='closed'?{}:null})};
 mountDrafts(app,z.object({studentRef:z.string().uuid(),accessToken:z.string()}),service,pool,schema);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
 const call=async(body,status=200)=>{
  const res=await fetch('http://127.0.0.1:'+server.address().port+'/drafts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({studentRef:'22222222-2222-4222-8222-222222222222',accessToken:'open',slot:'paraphrase',...body})});
  assert.equal(res.status,status);return res.json();
 };
 const links=[1,2,3].map(i=>'https://chatgpt.com/share/00000000-0000-4000-8000-00000000000'+i);
 const draft={links:links.slice(0,1),version:0,saved:1};
 assert.equal((await call(draft)).version,1);await call(draft,409);
 assert.deepEqual((await call({})).links,draft.links);
 for(const other of [{slot:'speaking'},{accessToken:'another'},{studentRef:'11111111-1111-4111-8111-111111111111'}])assert.deepEqual((await call(other)).links,[]);
 await call({...draft,accessToken:'closed'},409);await call({...draft,links:['bad']},400);
 await call({...draft,links:[links[0],links[0]]},400);
 await call({version:1,links,saved:2});await call({version:1,links:[],saved:0},409);
 assert.deepEqual((await call({})).links,links);
 await call({version:2,links:[],saved:0});assert.equal((await call({})).version,3);
 }finally{server.close();}
});
