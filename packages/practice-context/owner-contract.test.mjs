import test from 'node:test';
import assert from 'node:assert/strict';

function setup({createSharedHomeworkResolver,hash,uuid,CTA,code}){
 const now=Date.now(),binding={class_id:'1293',student_ref:uuid(),code:code,owner_proof:{mode:'shared'}};
 const base={apiVersion:1,classId:'1293',studentRef:binding.student_ref,courseId:'course1',googleUserId:'user1'};
 const owner={...base,capturedAt:new Date(now).toISOString(),sourceRevision:hash(JSON.stringify(base))};
 const work={id:'work1',courseId:'course1',title:'Bài tập cuối tuần',state:'PUBLISHED',materials:[{driveFile:{shareMode:'STUDENT_COPY',driveFile:{id:'template'}}}]};
 const submission={id:'sub1',courseId:'course1',courseWorkId:'work1',userId:'user1',assignmentSubmission:{attachments:[{driveFile:{id:'doc1'}}]}};
 const paragraph=(text,startIndex)=>({paragraph:{elements:[{
  startIndex,endIndex:startIndex+text.length+1,textRun:{content:text+'\n'}
 }]}});
 const document={documentId:'doc1',revisionId:'revision1',tabs:[{tabProperties:{tabId:'parent'},
  childTabs:[{tabProperties:{tabId:'child'},documentTab:{body:{
   content:[paragraph(CTA,1),paragraph(code,CTA.length+2)]
  }}}]}]};
 const state={works:[work],submission,document,owner,requests:[],reads:[],pages:false};
 const resolver=createSharedHomeworkResolver({schoolAccounts:async()=>['school@example.test'],url:'https://owner.test',key:'private-fixture',clock:()=>now,auth:{getAccessToken:async()=>({token:'fixture'})},docs:{read:async id=>{state.reads.push(id);return state.document;}},fetcher:async value=>{
  const u=new URL(value);state.requests.push(u);
  if(u.origin==='https://owner.test')return Response.json(state.owner);
  if(u.pathname==='/v1/courses/course1/students/user1')return Response.json({
   courseId:'course1',userId:'user1',profile:{id:'user1',emailAddress:'Learner@Example.test'}});
  if(u.pathname==='/v1/courses/course1')return Response.json({id:'course1',courseState:'ACTIVE',ownerId:'school'});
  if(u.pathname==='/v1/courses/course1/teachers/school')return Response.json({
   courseId:'course1',userId:'school',profile:{id:'school',emailAddress:'school@example.test'}});
  if(u.pathname==='/drive/v3/files/doc1/permissions')return Response.json({permissions:state.permissions});
  if(u.origin==='https://www.googleapis.com'&&u.pathname.startsWith('/drive/v3/files/')){
   const id=u.pathname.split('/').at(-1);
   return Response.json({id,mimeType:'application/vnd.google-apps.document',trashed:false,
    owners:state.unverified?.includes(id)?[]:[{emailAddress:state.fileOwner??'learner@example.test'}]});
  }
  if(u.pathname.includes('/work-for-other/'))return Response.json({error:{code:404}},{status:404});
  if(u.pathname.endsWith('/studentSubmissions/sub1'))return Response.json(state.submission);
  if(u.pathname.endsWith('/studentSubmissions')){
   assert.equal(u.pathname,'/v1/courses/course1/courseWork/-/studentSubmissions');
   assert.equal(u.searchParams.get('userId'),'user1');
   if(state.pages&&!u.searchParams.has('pageToken'))return Response.json({studentSubmissions:[],nextPageToken:'submissions-next'});
   return Response.json({studentSubmissions:state.submissions??(state.works.length?[state.submission]:[])});
  }
  if(state.pages&&u.pathname.endsWith('/courseWork')&&!u.searchParams.has('pageToken'))return Response.json({courseWork:[],nextPageToken:'next'});
  return Response.json({courseWork:state.works});
 }});
 return{binding,state,resolver};
}

for (const skill of ['Reading','Listening']) {
 const dir='../../products/'+skill.toLowerCase()+'-practice/src/';
 const {createSharedHomeworkResolver}=await import(dir+'shared-homework.js');
 const {hash,uuid}=await import(dir+'domain.js');
 const {CTA}=await import(dir+'docs.js');
 let code;
 if(skill==='Reading')code=(await import(dir+'lessons.js')).ROBOTS_CODE;
 else {
  const {registerAuthoredLesson}=await import(dir+'authored-content.js');
  code='67-practice-listening_shared-owner-contract';
  registerAuthoredLesson({code,lesson:9,title:'Homework fixture',totalMs:121000,audioMs:1000,reviewMs:120000,paragraphs:['A'],groups:[{id:'notes',kind:'completion',label:'Notes',start:31,end:31}]});
 }
 const fixture=()=>setup({createSharedHomeworkResolver,hash,uuid,CTA,code});
 test(skill+' rejects invalid context before any external read',async()=>{
  for (const proof of [undefined,null,{}, {mode:'private'}]) {
   const f=fixture();
   f.binding.owner_proof=proof;
   await assert.rejects(f.resolver(f.binding),{code:'DOC_CODE_MISMATCH',message:'Hồ sơ không dùng link '+skill+' chung.'});
   assert.equal(f.state.requests.length,0);
  }
  const f=fixture();
  f.binding.code='other';
  await assert.rejects(f.resolver(f.binding),{code:'DOC_CODE_MISMATCH',message:'Mã '+skill+' chưa được đăng ký.'});
  assert.equal(f.state.requests.length,0);
 });
 test(skill+' rechecks each cached identity component before lookup',async()=>{
  for(const field of ['classId','studentRef','code']){
   const f=fixture();
   f.binding.owner_proof.homework={...await f.resolver(f.binding),[field]:'other'};
   f.state.requests.length=0;
   await assert.rejects(f.resolver(f.binding),{code:'DOC_IDENTITY_MISMATCH',message:'Đích Homework đã lưu không đúng hồ sơ.'});
   assert.equal(f.state.requests.length,0);
  }
 });
 test(skill+' distinguishes missing and ambiguous targets',async()=>{
  const f=fixture();
  f.state.works=[];
  await assert.rejects(f.resolver(f.binding),{code:'HOMEWORK_NOT_FOUND',message:'Chưa có bản Homework cá nhân đúng mã; sẽ thử lại.'});
  const g=fixture();
  const children=g.state.document.tabs[0].childTabs;
  const extra=structuredClone(children[0]);extra.tabProperties.tabId='other';children.push(extra);
  await assert.rejects(g.resolver(g.binding),{code:'DOC_STATUS_AMBIGUOUS',message:'Có nhiều Homework cùng mã; cần kiểm tra.'});
 });
 test(skill+' defers only the unresolved coursework before body reads',async()=>{
  for(const reverse of [false,true]){
   const f=fixture(),s=f.state;
   const extra=structuredClone(s.submission);
   extra.id='sub2';extra.courseWorkId='work2';
   extra.assignmentSubmission.attachments=[{driveFile:{id:'doc2'}}];
   s.works.push({...s.works[0],id:'work2'});
   s.submissions=[s.submission,extra];
   if(reverse)s.submissions.reverse();
   s.unverified=['doc2'];
   assert.equal((await f.resolver(f.binding)).documentId,'doc1');
   assert.ok(s.reads.length>0&&s.reads.every(id=>id==='doc1'));
   s.reads=[];
   s.submission.assignmentSubmission.attachments.push({driveFile:{id:'doc3'}});
   if(reverse)s.submission.assignmentSubmission.attachments.reverse();
   s.unverified.push('doc3');
   await assert.rejects(f.resolver(f.binding));
   assert.deepEqual(s.reads,[]);
  }
 });
 test(skill+' does not read or replace an unverified cached document',async()=>{
  const f=fixture(),s=f.state;
  const cached=await f.resolver(f.binding);
  f.binding.owner_proof.homework=structuredClone(cached);
  s.requests=[];s.reads=[];s.unverified=['doc1'];
  await assert.rejects(f.resolver(f.binding));
  assert.deepEqual(s.reads,[]);
  assert.deepEqual(f.binding.owner_proof.homework,cached);
  assert.equal(s.requests.some(u=>u.pathname.endsWith('/courseWork')),false);
 });
 test(skill+' requires a verified school, learner access and the same issued link for submitted work',async()=>{
  for(const scenario of ['ok','noAccess','noLink','differentLink','newCta','wrongSchool']){
   const f=fixture(),s=f.state;
   const cached=await f.resolver(f.binding);
   f.binding.owner_proof.homework=structuredClone(cached);
   f.binding.id='binding1';f.binding.cta_verified_at='2026-01-01';
   s.reads=[];s.requests=[];s.submission.state='TURNED_IN';
   s.fileOwner=scenario==='wrongSchool'?'other@example.test':'school@example.test';
   s.permissions=scenario==='noAccess'?[]:[{type:'user',role:'reader',emailAddress:'learner@example.test'}];
   const url='https://example.test/practice';
   const pool={query:async(sql,args)=>{
    assert.equal(args[0],f.binding.id);assert.deepEqual(JSON.parse(args[1]),cached);
    return{rows:scenario==='noLink'?[]:[{url}]};
   }};
   let checked=0;
   const checkLink=(doc,link,target)=>{
    assert.equal(doc.documentId,'doc1');assert.equal(link,url);assert.equal(target.tabId,'child');
    checked++;
    if(scenario==='differentLink')throw Error('DOC_LINK_UNVERIFIED');
   };
   const job={kind:scenario==='newCta'?'cta':'status',binding_id:f.binding.id};
   const run=()=>f.resolver(f.binding,{pool,job,checkLink});
   if(scenario==='ok')assert.equal((await run()).documentId,'doc1');
   else await assert.rejects(run);
   assert.equal(checked,['ok','differentLink'].includes(scenario)?1:0);
   if(!checked)assert.deepEqual(s.reads,[]);
   assert.deepEqual(f.binding.owner_proof.homework,cached);
   assert.ok(!s.requests.some(u=>u.pathname.endsWith('/courseWork')));
  }
 });
}
