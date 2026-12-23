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
 const state={works:[work],submission,document,owner,requests:[],pages:false};
 const resolver=createSharedHomeworkResolver({url:'https://owner.test',key:'private-fixture',clock:()=>now,auth:{getAccessToken:async()=>({token:'fixture'})},docs:{read:async()=>state.document},fetcher:async value=>{
  const u=new URL(value);state.requests.push(u);
  if(u.origin==='https://owner.test')return Response.json(state.owner);
  if(u.pathname.includes('/work-for-other/'))return Response.json({error:{code:404}},{status:404});
  if(u.pathname.endsWith('/studentSubmissions/sub1'))return Response.json(state.submission);
  if(u.pathname.endsWith('/studentSubmissions')){
   assert.equal(u.pathname,'/v1/courses/course1/courseWork/-/studentSubmissions');
   assert.equal(u.searchParams.get('userId'),'user1');
   if(state.pages&&!u.searchParams.has('pageToken'))return Response.json({studentSubmissions:[],nextPageToken:'submissions-next'});
   return Response.json({studentSubmissions:state.works.length?[state.submission]:[]});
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
}
