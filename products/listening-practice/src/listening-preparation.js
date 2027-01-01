import {preparationGrant} from './audio-r2.js';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fail,hash} from './domain.js';
import {FULL,SHORT,lessonForAttempt} from './listening-routes.js';
import {createClassroomMappingAuthority} from './listening-classroom-mapping.js';

const unavailable=()=>fail('READINESS_UNAVAILABLE','Chưa xác minh được lộ trình của bạn. Hãy thử lại.',503);
const invalid=()=>fail('STUDY_STEP','Bước ôn đã thay đổi. Hãy mở lại bước đang học.',409);
const sum=data=>createHash('sha256').update(data).digest('hex');
const maxStudy=15*60000;
const ids=[0,1,2,3];
const approvedFiles=[
 '14155aceed78a0517b1cd415623f458fa1e97b1eeb5efac02fbcc138f4157f29',
 'a5ace32290165033f179c2999ffe1069578b206537f7c4ee3b830c19ea6d187a',
 '524e1b78949c8a6ef72728b99e4d118e6513dc99e5b721a5ccd872bf31c643f1',
 'd666fd45ec536ff44b906d949cf36deba6e5cc874d7a84fb03d00a3169629e12',
 'aea4cc765b96bd8ffd0404ee3d1677fc831cb6636bc78b985988171b02e3357b'
];

 const quotes=[
  ['I wanted some useful tips, but it was just ','.'],
  ['It gave a rather ','. I agree. They only talked to cyclists.'],
  ['I tried, but the maths was ','.'],
  ['I found it ', ', but the examples really helped. In the end, I understood it quite well.']
 ];

function extendListening(p,input,duration,sha){
 if(!input.listened)return;
 if(input.audioHash!==sha||input.listened.length>96)invalid();
 const merged=[];
 for(const [a,b] of [...p.listened,...input.listened].sort((x,y)=>x[0]-y[0])){
  if(!Number.isFinite(a)||!Number.isFinite(b)||a<0||b<=a||b>duration+.025)invalid();
  const tail=merged.at(-1);
  if(tail&&a<=tail[1]+.015)tail[1]=Math.max(tail[1],b);
  else merged.push([a,b]);
 }
 if(merged.length>96)invalid();
 p.listened=merged;
 p.enough=!!(merged[0]?.[0]<=.015&&merged[0][1]>=duration-.025);
}

export function buildListeningPreparation({context,supportPool,mappingAuthority,pack,mode,clock=Date.now,release=()=>({}),grant=preparationGrant,media,log=console.info}){
 const audit=(event,b,meta={})=>log(JSON.stringify({event:'listening_route_'+event,
  binding:hash(b.id).slice(0,16),version:pack.version,...meta}));
 async function classification(b,pinned) {
  const enabled=mode();
  if(enabled==='legacy')return {variant:'full'};
  if(enabled!=='on')fail('NEW_ATTEMPTS_PAUSED','Đang tạm ngừng mở lượt mới. Bạn vẫn có thể tiếp tục lượt đã lưu.',503);
  try{
   let classId=b.class_id,studentRef=b.student_ref;
   if(b.classroom_delivery_id){
    const mapped=await mappingAuthority.learner({courseId:b.classroom_course_id,googleUserId:b.classroom_google_user_id});
    if(mapped.state!=='mapped')unavailable();
    ({classId,studentRef}=mapped);
   }
   const snapshot=await context.snapshot();
   const active=snapshot.students.filter(row=>row.public_id===studentRef &&
    row.erp_course_class_id===String(classId)&&row.status==='approved');
   if(active.length!==1)unavailable();
   const contactId=active[0].erp_student_contact_id;
   if(!contactId||!snapshot.memberships.some(row=>row.erp_course_class_id===String(classId)&&
    row.erp_student_contact_id===contactId&&row.source_state==='active'))unavailable();
   const scope=hash(JSON.stringify([String(classId),contactId,b.assignment_id||b.classroom_delivery_id,b.content_id,pack.version]));
   if(pinned==='needs_support'||pinned==='standard')
    return {decision:pinned,variant:pinned==='needs_support'?'parts34':'full',scope};
   const {rows}=await supportPool.query('SELECT decision FROM assessment_support.k67_effective_classification WHERE erp_course_class_id=$1 AND erp_student_contact_id=$2',[String(classId),contactId]);
   const decision=rows[0]?.decision??'pending';
   if(rows.length>1 || !['needs_support','standard','pending'].includes(decision))unavailable();
   return {decision,variant:decision==='needs_support'?'parts34':'full',
    scope};
  }catch{audit('unavailable',b);unavailable();}
 }
 const fresh=(scope)=>({scope,version:pack.version,revision:0,stage:'intro',index:0,marks:[],
  chosen:[],typed:[],tries:[0,0,0,0],plays:[0,0,0,0,0],heard:false,
  answers:['','','',''],checked:[],checks:0,seek:0});
 const score=p=>ids.filter(i=>p.checked[i]===pack.keyMini[i]).length;
 const ok=(p,j)=>p.checked[j]===pack.keyMini[j];
 const locked=(p,j)=>ok(p,j)||p.misses[j]>=3;
 const complete=p=>p.guided?ids.every(j=>ok(p,j)||p.seen?.[j]):score(p)===4;
 const outcome=(p,j)=>ok(p,j)?(p.misses[j]?'Đúng sau gợi ý':'Tự làm đúng'):p.seen[j]?'Đã xem giải thích':'Chưa hoàn thành';
 const correct=(p,i)=>p.chosen[i]===pack.cards[i].correct;
 const done=p=>p.stage==='ready' || p.stage==='summary';
 function current(b,state,scope){
  const p=state.listeningPre?.scope===scope ? state.listeningPre : fresh(scope);
  if(p.deadline && clock()>=p.deadline && !done(p) && !complete(p)){
    p.expired=true;p.stage='summary';p.revision++;state.listeningPre=p;
    audit('expired',b,{correct:score(p),learned:ids.filter(i=>correct(p,i)).length});
  }
  return p;
 }
 async function authorize(b,state,variant,pinned){
  const plan=await classification(b,pinned);
  if(!variant&&mode()==='legacy')return FULL;
  if(plan.variant!==variant)fail('ROUTE_CHANGED','Lộ trình vừa thay đổi. Hãy xem lại phần chuẩn bị.');
  if(variant==='full')return FULL;
  const p=current(b,state,plan.scope);
  if(!done(p)||(!p.expired&&!complete(p)))fail('STUDY_REQUIRED','Bạn cần hoàn thành phần ôn trước khi làm bài.');
  audit('main',b,{guided:!!p.guided,expired:!!p.expired,correct:score(p)});
  p.stage='ready';
  return SHORT;
 }
 function present(b,p){
  const {stage,index,revision,heard,marks,deadline,expired=false}=p,card=pack.cards[index];
  const value={variant:'parts34',revision,stage,index,marks,expired,heard,
    remainingMs:deadline?Math.max(0,deadline-clock()):maxStudy,learned:ids.filter(i=>correct(p,i)).length,score:score(p)};
  value.guided=!!p.guided;
  if(p.guided)value.complete=complete(p);
  if(stage==='ready')return {...value,lesson:lessonForAttempt(b,{code:SHORT})};
  if(['fill','compare','meaning'].includes(stage)){
   value.audio={id:String(index),sha256:pack.files[index].sha256};
   value.typed=p.typed[index]||'';
   if(stage==='fill')Object.assign(value,{prompt:card.prompt,wordCount:card.phrase.split(' ').length});
   if(stage==='compare')Object.assign(value,{prompt:card.prompt,phrase:card.phrase,translation:card.translation,note:card.note});
   if(stage==='meaning')Object.assign(value,{question:card.question,choices:card.choices,chosen:p.chosen[index],
      correct:correct(p,index),hint:card.hints[p.chosen[index]]});
  }
  if(stage==='review'||stage==='summary')value.cards=pack.cards.map(({phrase,translation,note},i)=>({
    phrase,translation,note,...(p.guided?{outcome:outcome(p,[3,1,0,2][i])}:{}),learned:correct(p,i),applied:p.checked.length?pack.keyMini[[3,1,0,2][i]]===p.checked[[3,1,0,2][i]]:null}));
  if(stage==='mini')Object.assign(value,{group:pack.miniGroup,checks:p.checks,answers:p.answers,checked:p.checked,seek:p.seek,
   audio:{id:'cycling',sha256:pack.files.cycling.sha256},edges:pack.edges,
   feedback:p.checked.map((answer,i)=>{const ok=answer===pack.keyMini[i];return {ok,message:ok?pack.why[i]:pack.clue[i]};})});
  if(p.guided&&stage==='mini'){
   value.listened=p.listened;
   value.enough=!!p.enough;
   value.feedback=p.checked.map((answer,j)=>{
    const key=pack.keyMini[j],card=pack.cards[[2,1,3,0][j]],reveal=locked(p,j);
    return {ok:ok(p,j),misses:p.misses[j],seen:p.seen[j],outcome:outcome(p,j),
     ...(p.misses[j]>=2?{quote:quotes[j],phrase:card.phrase,translation:card.translation}:{}),
     ...(reveal?{answer:key+' · '+pack.miniGroup.options.find(o=>o.value===key).text}:{}),
     message:reveal?pack.why[j]:pack.clue[j]};
   });
  }
  return value;
 }
 async function step(b,state,input,clip=false,pinned){
  const {variant,scope}=await classification(b,pinned);
  if(variant!=='parts34'){
    if(clip)invalid();
    return {variant:'full',stage:'ready',lesson:lessonForAttempt(b,{code:FULL})};
  }
  const p=current(b,state,scope),i=p.index,{action,revision}=input;
  const flags=release();
  if(clip){
    const permitted=p.stage==='mini'?'cycling':['fill','compare','meaning'].includes(p.stage)?String(i):null;
    if(!permitted||input.id!==permitted)invalid();
    if(flags.cdn||p.guided){
      const data=grant(permitted,pack.files[permitted].sha256,flags.pagesOnly||input.backup);
      audit('audio',b,{guided:!!p.guided,index:permitted,source:data.primary?'r2':'pages',direct:!!input.direct});
      return {grant:data};
    }
    audit('audio',b,{index:permitted,source:input.backup?'fallback':'primary'});
    return media(permitted,input.backup);
  }
  if(p.stage==='intro'&&flags.guided)p.guided=true;
  if(p.guided&&!input.guided&&!done(p))fail('RELOAD_REQUIRED','Hãy tải lại trang để tiếp tục phần ôn đã lưu.',409);
  if(input.playback&&action==='inspect')audit('playback',b,{...input.playback,index:p.stage==='mini'?4:i});
  if(action==='inspect'||revision!==p.revision)return {...present(b,p),...(action!=='inspect'?{resynced:true}:{})};
  const from=p.stage;
  if(action==='start'&&from==='intro'){
    if(flags.hold)fail('PREPARATION_PAUSED','Đang khôi phục âm thanh. Vui lòng thử lại sau.',503);
    if(p.guided)Object.assign(p,{misses:ids.map(()=>0),seen:ids.map(()=>false),listened:[]});
    p.deadline=clock()+maxStudy;p.stage='fill';
  }else if(action==='heard'&&['fill','compare','meaning','mini'].includes(from)){
    p.heard=true;p.plays[from==='mini'?4:i]++;
  }else if(action==='draft'&&from==='fill'&&typeof input.text==='string'){
    p.typed[i]=input.text;
  }else if(action==='compare'&&from==='fill'&&p.heard){
    p.typed[i]=input.text||'';p.stage='compare';p.heard=false;
  }else if(action==='meaning'&&from==='compare'&&p.heard){
    p.stage='meaning';
  }else if(action==='pick'&&from==='meaning'&&!correct(p,i)&&[0,1,2].includes(input.choice)){
    p.chosen[i]=input.choice;p.tries[i]++;
  }else if(action==='next'&&from==='meaning'&&correct(p,i)){
    if(i===3)p.stage='review';else{p.index++;p.stage='fill';p.heard=false;}
  }else if(action==='mini'&&from==='review'&&ids.every(j=>correct(p,j))){
    p.stage='mini';p.heard=false;
  }else if(p.guided&&['draft','check','ack'].includes(action)&&from==='mini'){
    const {answers}=input;
    if(!answers||answers.length!==4||!answers.every(a=>/^[A-F]?$/.test(a)))invalid();
    const focus=ids.find(j=>!ok(p,j)&&!p.seen[j]);
    if(p.checks&&answers.some((a,j)=>(j!==focus||locked(p,j))&&a!==p.checked[j]))invalid();
    if(p.checks&&!answers.every(Boolean))invalid();
    if(input.seek!==undefined)p.seek=Math.min(input.seek,pack.edges[4]);
    if(!p.checks)extendListening(p,input,pack.edges[4],pack.files.cycling.sha256);
    p.answers=answers.slice();
    if(action==='check'){
      if(!p.enough||!answers.every(Boolean)){
       audit('blocked',b,{enough:!!p.enough});invalid();
      }
      if(p.checks&&(focus===undefined||locked(p,focus)||answers[focus]===p.checked[focus]))invalid();
      for(const j of ids)if(!ok(p,j)&&answers[j]!==p.checked[j]&&answers[j]!==pack.keyMini[j])p.misses[j]++;
      p.checked=answers.slice();p.checks++;
    }else if(action==='ack'){
      if(input.item!==focus||focus===undefined||p.misses[focus]!==3)invalid();
      p.seen[focus]=true;
    }
  }else if(['draft','check'].includes(action)&&from==='mini'){
    const answers=input.answers;
    if(!answers||answers.length!==4||!answers.every(a=>/^[A-F]?$/.test(a)))invalid();
    p.answers=answers.map((answer,j)=>p.checked[j]===pack.keyMini[j]?p.checked[j]:answer);
    if(input.seek!==undefined)p.seek=Math.min(input.seek,pack.edges[4]);
    if(action==='check'){
     if(!p.answers.every(Boolean))invalid();
     p.checked=[...p.answers];p.checks++;
    }
  }else if(action==='summary'&&from==='mini'&&complete(p)){
    p.stage='summary';
  }else if(action==='finish'&&from==='summary'&&(p.expired||complete(p))){
    p.marks=[...new Set(input.marks||[])];p.stage='ready';
  }else if(action==='mark'&&from==='summary'){
    p.marks=[...new Set(input.marks||[])];
  }else invalid();
  if(input.playback)audit('playback',b,{...input.playback,index:from==='mini'?4:i});
  p.revision++;
  state.listeningPre=p;
  if(from!==p.stage||action==='check'||action==='pick'||action==='ack'||(action==='draft'&&p.enough))audit('study',b,{
   guided:!!p.guided,enough:!!p.enough,misses:p.misses,seen:p.seen,action,stage:p.stage,index:p.index,
   checks:p.checks,correct:score(p),expired:!!p.expired,plays:p.plays,tries:p.tries});
  return present(b,p);
 }
 return {authorize,step,audit,decision67:async b=>(await classification(b)).decision,k67:async b=>(await classification(b)).variant==='parts34',legacy:()=>mode()==='legacy'};
}

function readRelease(directory){
 try{return JSON.parse(readFileSync(resolve(directory,'preparation-release.json'),'utf8'));}
 catch{return {};}
}
export async function loadListeningPreparation({context,Pool,env=process.env}){
 const directory=env.LISTENING_PRE_HOMEWORK_DIR;
 if(!directory)return null;
 const pack=JSON.parse(readFileSync(resolve(directory,'pre.json'),'utf8'));
 const buffers={};
 if(pack.version!=='listening-b15-20261217-v1'||pack.cards?.length!==4||pack.keyMini!=='EDAB'||pack.edges?.length!==5)
  throw Error('Invalid Listening preparation');
 for(const [i,id] of ['0','1','2','3','cycling'].entries()){
  const entry=pack.files[id];
  if(entry.file!==id+'.wav'||entry.sha256!==approvedFiles[i])throw Error('Preparation audio version mismatch');
  // Legacy files are needed only while the CDN switch is off.
  if(readRelease(directory).cdn)continue;
  const bytes=readFileSync(resolve(directory,entry.file));
  if(sum(bytes)!==entry.sha256)throw Error('Preparation audio damaged');
  buffers[id]=bytes;
 }
 const connect=key=>{
  if(!env[key])throw Error('Missing Listening preparation data source');
  const pool=new Pool({connectionString:env[key],max:2,connectionTimeoutMillis:2500,statement_timeout:2500,allowExitOnIdle:true,
   options:'-c default_transaction_read_only=on'});
  pool.on?.('error',()=>console.error(JSON.stringify({event:'listening_route_database_connection'})));
  return pool;
 };
 const supportPool=connect('LISTENING_PRE_HOMEWORK_SUPPORT_DATABASE_URL');
 const mappingPool=connect('LISTENING_PRE_HOMEWORK_MAPPING_DATABASE_URL');
 const mappingAuthority=createClassroomMappingAuthority({pool:mappingPool});
 // A dependency outage must not prevent existing attempts from being served.
 const mode=()=>{try{return readFileSync(resolve(directory,'rollout'),'utf8').trim();}catch{return 'hold';}};
 return buildListeningPreparation({context,supportPool,mappingAuthority,pack,mode,
  release:()=>readRelease(directory),
  media:id=>{
   const bytes=buffers[id]||readFileSync(resolve(directory,pack.files[id].file));
   if(sum(bytes)!==pack.files[id].sha256)invalid();
   return {bytes};
  }});
}
