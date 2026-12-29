import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
export class SupportError extends Error {
 constructor(message='Hãy tải lại tiến độ ôn và thử lại.'){
  super(message);this.name='SupportError';this.status=409;this.code='RELOAD_SUPPORT';
  this.details={message};
 }
}
const invalid=message=>{throw new SupportError(message)};
const sum=x=>createHash('sha256').update(x).digest('hex');
const norm=v=>v.trim().toLowerCase().replace(/[.,]$/,'').replace(/^(true|false|yes|no|not given)$/,(x)=>x==='not given'?'ng':x[0]);
export function matches(v,key){
 if(typeof v!=='string'||v.length>150)return false;
 if(!key.includes('+'))return norm(v)===norm(key);
 const pair=v.toLowerCase().trim().split(/[\s+,/&]+/);
 return pair.length===2&&pair.sort().join('+')===key.toLowerCase().replaceAll(' ','');
}
export function heard(ranges,duration){
 if(!Number.isFinite(duration)||duration<=0||!Array.isArray(ranges)||ranges.length>200)return false;
 let through=0;
 for(const pair of ranges){
  if(!Array.isArray(pair)||pair.length!==2)return false;
  const [a,b]=pair;
  if(!Number.isFinite(a)||!Number.isFinite(b)||a<0||a>through+0.015||b<=a||b>duration+.025)return false;
  through=Math.max(b,through);
 }
 return through>0&&through>=duration-.025;
}
export function lessonStep(pack,prev,input,now,files={}){
 const {items,split}=pack;
 const s=structuredClone(prev||{rev:0,index:0,log:[],tries:0,started:null,stage:'intro'});
 const {action}=input;
 if(action!=='inspect'&&input.rev!==s.rev)invalid();
 const listening=pack.id.startsWith('L');
 const round=()=>s.index<split?1:2;
 const key=()=>round()===1?pack.map?'map':String(s.index):'passage';
 const ready=()=>s.stage==='done'||s.stage==='expired';
 if(s.started!==null&&!ready()&&now-s.started>=900000){s.stage='expired';s.rev++}
 else if(!ready()&&pack.map&&round()===1&&s.started!==null&&now-s.started>=240000){
  s.index=split;s.stage='task';s.tries=0;s.mapTimedOut=true;s.rev++;
  delete s.batch;delete s.draft;delete s.fields;delete s.heard;
 }
 else if(action!=='inspect'){
  if(ready())invalid();
  const q=items[s.index];
  if(action==='start'&&s.stage==='intro'){
   s.started=now;s.stage='task';
  }else if(action==='draft'&&s.stage==='task'){
   if(Array.isArray(input.fields)){
    const n=s.batch?1:round()===2?items.length-split:pack.map?split:1;
    if(input.fields.length!==n||input.fields.some(x=>typeof x!=='string'||x.length>150))invalid();
    s.fields=input.fields;
   }else{
    if(typeof input.value!=='string'||input.value.length>150)invalid();
    s.draft=input.value;
   }
  }else if(action==='listen'&&listening&&s.stage==='task'){
   const clip=files[key()];
   if(!clip||!heard(input.ranges,clip.seconds))invalid('Hãy nghe đủ đoạn trước khi kiểm.');
   s.heard=key();
  }else if(action==='reveal'&&s.stage==='task'&&listening&&round()===1&&!pack.map&&s.heard===key()){
   delete s.fields;s.typed=String(input.typed??'').slice(0,150);
  }else if(action==='check'&&s.stage==='task'){
   if(listening&&(s.heard!==key()||round()===1&&!pack.map&&s.typed===undefined))invalid();
   const count=round()===2?items.length-split:pack.map?split:1;
   if(count>1&&!s.batch){
    if(!Array.isArray(input.values)||input.values.length!==count||input.values.some(v=>typeof v!=='string'||!v.trim()||v.length>150))invalid('Điền đủ các câu rồi kiểm.');
    if(pack.map&&round()===1){
     if(input.values.some(v=>!/^[A-I]$/i.test(v.trim())))invalid('Mỗi vị trí cần một chữ cái từ A đến I.');
     // Preserve the six first choices even when the review timer expires mid-explanation.
     s.mapFirst=input.values.reduce((score,v,i)=>score+Number(matches(v,items[i].answer)),0);
    }
    s.batch=input.values.slice();
   }
   const value=s.tries||count===1?input.value:s.batch[s.index<split?s.index:s.index-split];
   if(typeof value!=='string'||!value.trim()||value.length>150)invalid();
   const ok=matches(value,q.answer);
   delete s.fields;s.tries++;s.draft=value;
   if(ok||pack.map&&round()===1||s.tries>=3&&(!listening||round()===2)){
    s.log.push({index:s.index,tries:s.tries,first:s.tries===1&&ok,correct:ok,typed:s.typed});
    s.stage='feedback';
   }
  }else if(action==='next'&&s.stage==='feedback'){
   s.index++;s.tries=0;delete s.typed;delete s.draft;
   if(s.index===split){delete s.batch;delete s.heard}
   s.stage=s.index===items.length?'done':'task';if(s.stage==='done')s.finished=now;
  }else invalid();
  s.rev++;
 }
 const result={...(pack.map&&round()===2?{mapFirst:s.mapFirst??s.log.filter(x=>x.index<split&&x.first).length}:{}),rev:s.rev,stage:s.stage,index:s.index,count:items.length,split,scope:pack.scope,goal:pack.goal,
   left:s.started===null?900000:Math.max(0,900000-(now-s.started)),first:s.log.filter(x=>x.first).length,reviewed:s.log.length};
 if(!ready()&&s.stage!=='intro'){
  const q=items[s.index],one=round()===1,feedback=s.stage==='feedback';
  const batch=!one||!!pack.map;
  Object.assign(result,{listening,warm:pack.id==='L16',round:round(),draft:s.draft,fields:s.fields,mapTimedOut:s.mapTimedOut,mapLeft:pack.map&&one?Math.max(0,240000-(now-s.started)):null,heard:s.heard===key(),map:one?pack.map:null,
    clip:listening?key():null,card:q.card,typed:s.typed,reveal:s.typed!==undefined?q.hints[1]:null,
    intro:one?[]:pack.intro,tries:s.tries,
    prompts:batch&&!s.batch?items.slice(one?0:split,one?split:items.length).map(x=>x.prompt):[q.prompt],
    pending:!!s.batch&&!s.tries,batch:batch&&!s.batch,
    hint:s.tries&&!feedback?q.hints[Math.min(s.tries-1,q.hints.length-1)]:null});
  if(listening&&!one&&s.tries>=2)result.transcript=pack.transcript;
  if(feedback)result.feedback={ok:s.log.at(-1).correct,answer:q.answer,why:q.why};
 }
 return {state:s,result};
}
export function library(root=process.env.K67_SUPPORT_ROOT){
 if(!root)return null;
 const bytes=readFileSync(join(root,'packs.private.json'));
 if(sum(bytes)!==process.env.K67_SUPPORT_SHA256)throw Error('K67 pack checksum mismatch');
 const packs=Object.values(JSON.parse(bytes));
 const index=new Map();
 for(const pack of packs){
  if(!pack.code)continue;
  if(index.has(pack.code)||!pack.version)throw Error('Invalid K67 scope');
  index.set(pack.code,pack);
 }
 const active=new Set((process.env.K67_SUPPORT_IDS||'').split(',').filter(Boolean));
 const audioIndex=readFileSync(join(root,'audio.json'));
 if(process.env.K67_AUDIO_SHA256&&sum(audioIndex)!==process.env.K67_AUDIO_SHA256)throw Error('K67 audio index mismatch');
 const media=JSON.parse(audioIndex),pinnedAudio=new Map();
 for(const id of active){
  const p=packs.find(x=>x.id===id);
  if(!p?.code)throw Error('Unbound K67 lesson '+id);
  if(id.startsWith('L'))for(const k of ['passage',...(p.map?['map']:['0','1','2','3']),...(id==='L16'?['warm']:[])]){
   const rec=media[id]?.[k];
   if(!rec||!Number.isFinite(rec.seconds)||rec.seconds<=0||!/^[a-f0-9]{64}$/.test(rec.sha256))throw Error('Missing K67 sound '+id);
   const audio=readFileSync(join(root,rec.sha256+'.wav'));
   if(sum(audio)!==rec.sha256)throw Error('Unexpected K67 sound '+id);
   pinnedAudio.set(rec.sha256,audio);
  }
 }
 return {match(b,includeOld=false){
  const pack=index.get(b.code);
  if(!pack||!includeOld&&!active.has(pack.id))return null;
  if(b.version===pack.version)return pack;
  // The private, checksum-pinned manifest names only audited historical editions.
  // Equivalent content still owns a separate draft. Older different content stays native.
  if(typeof b.version==='string'&&b.version){
   if(pack.previousUnmodifiedVersion===b.version)return null;
   if(pack.sameContentVersion===b.version)return {...pack,version:b.version};
  }
  invalid('Phiên bản bài đã thay đổi. Hãy mở lại từ link lớp.');
 },media,root,backup:ref=>pinnedAudio.get(ref)};
}
export const lib=library();
export function supportKey(scope,pack){
 if(!Array.isArray(scope)||!scope.length||scope.some(x=>!['string','number'].includes(typeof x)||!String(x).trim()))invalid();
 return sum(JSON.stringify([...scope,pack.code,pack.version,'k67-dec26-r1']));
}
// These counters share the locked progress row, without changing the answer revision.
// Store neither raw answers nor words, URLs, account identifiers or audio.
export function addSignal(pack,previous,input,now){
 const a={...previous},event=input.event;
 if(!['lookup','audio_failed','audio_backup','sync_failed','main_entry'].includes(event))invalid();
 if(event==='lookup'){
  if(!Number.isInteger(input.index)||input.index<0||input.index>=(pack.gloss?.length||0))invalid();
  const counts={...a.lookups};
  counts[input.index]=Math.min(65535,(counts[input.index]||0)+1);
  a.lookups=counts;
 }
 if(event.startsWith('audio_')&&!pack.id.startsWith('L'))invalid();
 a[event]=Math.min(65535,(a[event]||0)+1);
 a.updated=now;
 return a;
}
export async function runStep(db,scope,pack,input,now,requireReady=false){
 const id=supportKey(scope,pack);
 await db.query('INSERT INTO k67_support_progress(scope) VALUES($1) ON CONFLICT DO NOTHING',[id]);
 const rows=(await db.query('SELECT state FROM k67_support_progress WHERE scope=$1 FOR UPDATE',[id])).rows;
 if(rows.length!==1)invalid();
 const prev=rows[0].state;
 if(input.action==='signal'){
  if(!prev)invalid();
  const activity=addSignal(pack,prev.activity,input,now);
  await db.query('UPDATE k67_support_progress SET state=$2,updated_at=now() WHERE scope=$1',[id,{...prev,activity}]);
  return {recorded:true};
 }
 const {state,result}=lessonStep(pack,prev,input,now,lib.media[pack.id]);
 if(!state.activity)state.activity={opened:now};
 if(input.action==='start'&&state.started===now)state.activity.started=now;
 if(prev?.stage!==state.stage&&state.stage==='expired')state.activity.expired=now;
 if(prev?.stage!==state.stage&&state.stage==='done')state.activity.completed=now;
 if(input.action==='listen'&&state.heard)state.activity.lastPlayed=now;
 result.hasGloss=!!pack.gloss?.length;
 if(state.rev!==prev?.rev||!prev?.activity)await db.query('UPDATE k67_support_progress SET state=$2,updated_at=now() WHERE scope=$1',[id,state]);
 if(requireReady&&!['done','expired'].includes(state.stage))invalid('Hãy hoàn thành phần ôn trước khi bắt đầu bài chính.');
 if(input.action==='audio'){
   invalid();
 }
 return result;
}
export function clipData(pack,key,result,files=lib){
 if(result.map&&result.heard)invalid();
 if(!result.clip||key!==result.clip&&!(pack.id==='L16'&&key==='warm'))invalid();
 const rec=files.media[pack.id]?.[key];
 if(!rec)invalid();
 let bytes,backup=false;
 try{bytes=readFileSync(join(files.root,rec.sha256+'.wav'))}catch{}
 if(!bytes||sum(bytes)!==rec.sha256){
  bytes=files.backup?.(rec.sha256);backup=true;
  if(!bytes||sum(bytes)!==rec.sha256)invalid('Chưa tải được đúng bản thu. Giữ lại phần đang làm rồi thử lại.');
 }
 return {audio:bytes.toString('base64'),seconds:rec.seconds,sha256:rec.sha256,backup};
}

export function progress67(pack,state,now){
 if(!pack||!state)return null;
 const length=state.started==null?0:Math.min(900000,Math.max(0,(state.finished??now)-state.started));
 const first=state.log.filter(x=>x.first).length,helped=state.log.filter(x=>x.correct&&!x.first).length;
 const map=pack.map?state.mapFirst??state.log.filter(x=>x.index<pack.split&&x.first).length:null;
 const status=state.stage==='done'?'Đã ôn xong':state.stage==='expired'||length===900000?'Hết giờ':state.started==null?'Chưa bắt đầu':'Đang ôn';
 return [pack.scope,...(pack.legacy?['Phần luyện thêm tự chọn']:[]),status+' · '+Math.ceil(length/1000)+' giây','Đã kiểm '+state.log.length+'/'+pack.items.length,'Tự đúng '+first,'Đúng sau gợi ý '+helped,'Đọc chữa '+(state.log.length-first-helped),...(map===null?[]:['Map lần đầu '+map+'/6']),...(state.activity?.lookup?['Tra nghĩa '+state.activity.lookup+' lượt']:[]),...(state.activity?.audio_failed?['Lỗi tải âm thanh '+state.activity.audio_failed+' lần']:[]),'Câu đích bài chính '+pack.targets.join(', ')].join(' · ');
}
export async function readProgress67(db,scope,pack,now){
 if(!pack)return null;
 const r=await db.query('SELECT state FROM k67_support_progress WHERE scope=$1',[supportKey(scope,pack)]);
 return progress67(pack,r.rows[0]?.state,now);
}
