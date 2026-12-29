// Internal attempt codes are never assignment codes. Resolve them even after rollback.
import {authoredLesson, registerAuthoredLesson} from './authored-content.js';
const plans = new Map();
const variants = new Map();
const select = (obj,ids) => Object.fromEntries(ids.map(id=>{
 if(!Object.hasOwn(obj,id))throw Error('Missing support item '+id);
 return [id,obj[id]];
}));
export function install(code,version,numbers,audio){
 const source=authoredLesson(code);
 if(!source || plans.has(code))throw Error('Unknown or duplicate source '+code);
 const reading=!!source.passages, fields=reading?'passages':'parts';
 const list=source[fields];
 if(!numbers.length||numbers.some((n,i)=>!Number.isInteger(n)||n<1||n>list.length||(i&&n<=numbers[i-1])))throw Error('Invalid selection');
 let time=0;
 const units=numbers.map(n=>{
   const u=list[n-1];
   if(reading)return u;
   const startMs=time;
   time+=u.endMs-u.startMs;
   return {...u,startMs,endMs:time};
 });
 const groups=source.groups.filter(g=>units.some(u=>u.start<=g.start&&g.end<=u.end));
 const paragraphs=reading?units.flatMap(u=>u.paragraphs):numbers.map(n=>source.paragraphs[n-1]);
 const label=(reading?'Passage ':'Part ')+numbers.join(', ');
 const id=code+'_k67_'+numbers.join('')+'_r1';
 if(!reading&&(!audio||audio.durationMs!==time||!(/^[a-f0-9]{64}$/).test(audio.sha256)))throw Error('Audio metadata mismatch');
 const lesson=registerAuthoredLesson({...source,code:id,title:label,sourceLabel:label,
   [fields]:units,groups,paragraphs,preparationGroups:groups,
   ...(reading?{totalMs:1200000*units.length}:{readAheadMs:0,audioMs:time,totalMs:time+source.reviewMs})});
 plans.set(code,{id,version});
 variants.set(id,{code,version,lesson,audio});
}
export function attemptCode(b,enabled){
 const plan=plans.get(b.code);
 if(!enabled||!plan)return b.code;
 if(plan.version!==b.version)throw Error('Support version mismatch');
 return plan.id;
}
export function lessonOf(a){
 const v=variants.get(a?.code);
 return v&&{...structuredClone(v.lesson),code:v.code};
}
export function subset(def,a){
 const v=variants.get(a?.code);
 if(!v)return def;
 if(def.lesson.code!==v.code||!def.authored)throw Error('Wrong source');
 const lesson=lessonOf(a),ids=lesson.questionIds;
 const groups=def.groups.filter(g=>ids.includes(String(g.start)));
 const actual=groups.flatMap(g=>g.questions.map(q=>String(q.n)));
 if(JSON.stringify(ids)!==JSON.stringify(actual))throw Error('Question coverage mismatch');
 const out={authored:true,lesson,groups,mcq:[]};
 if(v.audio){
  if(def.audio.sha256!==v.audio.source)throw Error('Wrong recording');
  out.audio={sha256:v.audio.sha256,durationMs:v.audio.durationMs};
 }else{
  out.passage=select(def.passage,lesson.paragraphs);
  if(def.passageSubtitles)out.passageSubtitles=Object.fromEntries(lesson.passages.filter(p=>Object.hasOwn(def.passageSubtitles,p.id)).map(p=>[p.id,def.passageSubtitles[p.id]]));
 }
 return out;
}
export function take(b,a){
 const v=variants.get(a?.code);
 if(!v)return b;
 if(b.code!==v.code||b.version!==v.version)throw Error('Wrong binding');
 const {questionIds,paragraphs}=v.lesson;
 const explanations={entries:select(b.explanations.entries,questionIds)};
 if(b.explanations.passage)explanations.passage=select(b.explanations.passage,paragraphs);
 return {...b,definition:subset(b.definition,a),answer_key:select(b.answer_key,questionIds),explanations};
}

for(const row of [["67-practice-listening_c21_t2_full_test","c21-t2-full-listening-20261109-v1",[2,3],{"sha256":"82707edf1c214ad8c7c6cac3af0dca8de1e67f9601d050528b25788a663db6fe","source":"9e0e08bba2be584d6b6b155d2f0ee5fd97781fbcb90612c2f6195438cf6ff296","durationMs":753581}],["67-practice-listening_c21_t3_full_test","c21-t3-full-listening-20261112-v2",[1,3,4],{"sha256":"9636da455145968fd281212fa0ecf2a5300a6cc24df3bd452a7ee035e2d5b5e4","source":"6767e6dbb7887cd9788de72e4c10b43d0ab97a06481b4e09d2bfa82ca720c72b","durationMs":1178159}],["67-practice-listening_c21_t4_full_test","c21-t4-full-listening-20261203-v1",[2,3,4],{"sha256":"4ca891bf6c52177428e2c0d4619784e98e9a91e6a158e019daed0b199620be28","source":"526685be4432072c27b75cda3aeb0d6a2b63e66743d61d712662f6cc2e6faa68","durationMs":1112440}]])install(...row);
