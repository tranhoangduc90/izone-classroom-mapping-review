import {fail,hash} from './domain.js';
import {readFileSync} from 'node:fs';
export const code14='67-practice-reading_c21_t1_full_test';
const ids=['v0','v1','v2','v3','v4','v5','p0','p1','p2','p3'];
const bad=()=>fail('PRE_INVALID','Hãy kiểm tra lại thông tin của câu đang làm.',400);
const conflict=()=>fail('PRE_CHANGED','Tiến độ đã thay đổi. Mở lại phần ôn để tiếp tục.',409);
const same=(a,b)=>a.length===b.length&&a.every(x=>b.includes(x));
export function config14(env){
 const path=env.READING_14_PACK_PATH, scope=env.READING_14_SCOPE_PATH;
 if(!path&&!scope)return null;
 const read=p=>JSON.parse(readFileSync(p,'utf8'));
 const pack=read(path);
 if(pack.code!==code14||!pack.version||!pack.contentVersion||pack.cards.length!==6||
 !same(ids,Object.keys(pack.items))||!same(ids,Object.keys(pack.solutions))||
 ids.some(k=>!pack.solutions[k].answer||pack.solutions[k].hints.length!==2||!pack.solutions[k].explanation)||
 pack.glossary.length!==170||new Set(pack.glossary.map(g=>g.loc+'/'+g.start)).size!==170||
 pack.glossary.some(g=>!g.en||!g.vi||g.end-g.start!==g.en.length))throw Error('Invalid lesson 14');
 return {pack,async classes(db){
  const s=read(scope);
  if(s.currentK67===true){
   const {rows}=await db.query('SELECT class_code,class_id::text AS id FROM mapping.k67_cta_classes');
   const map=new Map(rows.map(r=>[r.class_code,r.id]));
   if(!map.size||map.size!==rows.length)throw Error('Invalid scope');
   return map;
  }
  if(!Array.isArray(s)||!s.every(x=>typeof x==='string'&&x.trim()))throw Error('Invalid scope');
  return new Set(s);
 }};
}
export function state14(pack,m,now){
 const outcome=m.outcome||{};
 const done=ids.every(k=>outcome[k]);
 const expired=!!m.until&&now>=m.until;
 const {items,guide,cards,sentences,glossary,version}=pack;
 const solved=Object.fromEntries(ids.filter(k=>outcome[k]||m.errors?.[k]===3).map(k=>[k,pack.solutions[k]]));
 return {needsSupport:true,lesson14:true,done:done||expired,expired:!done&&expired,now,until:m.until,rev:m.rev||0,
  outcome,errors:m.errors||{},draft:m.draft||{},feedback:m.feedback||{},last:m.last,solved,items,guide,cards,sentences,glossary,version};
}
export function update14(pack,m,i,now){
 if(i.version!==pack.version)conflict();
 const digest=hash(JSON.stringify(i));
 if(m.last===i.op){if(m.digest!==digest)conflict();return m}
 if(!i.op||i.rev!==(m.rev||0))conflict();
 const view=state14(pack,m,now);
 if(view.done)return m;
 const next={...m,rev:i.rev+1,last:i.op,digest};
 if(i.action==='start')return {...next,until:m.until||now+900000};
 if(!m.until)conflict();
 const k=i.item, draft=m.draft||{};
 if(i.action==='draft'){
  const page=i.page;
  if(!['cards','guide',...ids].includes(page)||!Number.isInteger(i.card)||i.card<0||i.card>5)bad();
  if(page!=='cards'&&!view.outcome[page]&&page!=='guide'&&page!==ids.find(x=>!view.outcome[x]))conflict();
  if(page==='guide'&&!ids.slice(0,6).every(x=>view.outcome[x]))conflict();
  return {...next,draft:{page,card:i.card,answer:i.answer||'',evidence:i.evidence||[],missing:i.missing||''}};
 }
 if(k!==ids.find(x=>!view.outcome[x])||!ids.includes(k))conflict();
 const sol=pack.solutions[k],count=view.errors[k]||0;
 const finish=kind=>({...next,outcome:{...view.outcome,[k]:kind},draft:{...draft,page:k}});
 if(i.action==='ack'){if(count!==3)conflict();return finish('reviewed')}
 if(i.action!=='answer'||count>=3)conflict();
 const value=String(i.answer??'').trim(),e=i.evidence||[],missing=i.missing||'';
 const vocab=k.startsWith('v');
 const choices=vocab?['A','B']:k==='p2'?['A','B','C']:pack.items[k].options;
 if(!value||(choices.length&&!choices.includes(value))||new Set(e).size!==e.length||
 e.some(x=>!Object.hasOwn(pack.sentences,x))||(vocab?e.length:!e.length)||
 (k==='p1'&&value==='NOT GIVEN'?!['A','B','C'].includes(missing):!!missing))bad();
 const a=value.toLowerCase()===sol.answer.toLowerCase(),b=vocab||sol.evidence.some(s=>same(s,e)),c=!sol.missing||sol.missing===missing;
 next.draft={page:k,answer:value,evidence:e,missing};
 if(a&&b&&c)return {...finish(count?'guided':'first'),draft:next.draft};
 const hint=[a?'Đáp án đúng.':'Xem lại đáp án.'];
 if(!vocab){
  const sets=sol.evidence;
  hint.push(b?'Dẫn chứng đúng.':sets.some(s=>e.every(x=>s.includes(x)))?'Giữ câu đã chọn và tìm thêm.':sets.some(s=>s.every(x=>e.includes(x)))?'Bỏ bớt dẫn chứng thừa.':sets.some(s=>s.some(x=>e.includes(x)))?'Thay câu chưa phù hợp.':'Chọn lại dẫn chứng.');
  if(k==='p1'&&value==='NOT GIVEN')hint.push(c?'Thông tin thiếu đúng.':'Xem lại thông tin còn thiếu.');
 }
 if(count<2)hint.push(sol.hints[count]);
 return {...next,errors:{...view.errors,[k]:count+1},feedback:{...view.feedback,[k]:hint.join(' ')}};
}
export async function save14(pool,keys,material,input){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query("INSERT INTO reading_practice.pre_homework_progress(subject_key,content_id,pre_version,marks) VALUES ($1,$2,$3,'{}') ON CONFLICT DO NOTHING",keys);
  const where=' WHERE subject_key=$1 AND content_id=$2 AND pre_version=$3';
  const {rows}=await db.query('SELECT marks FROM reading_practice.pre_homework_progress'+where+' FOR UPDATE',keys);
  const m=update14(material,rows[0].marks,input,Date.now());
  await db.query('UPDATE reading_practice.pre_homework_progress SET marks=$4,updated_at=now()'+where,[...keys,m]);
  await db.query('COMMIT');
  return state14(material,m,Date.now());
 }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}
