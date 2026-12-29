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

for(const [book,test,ver,nums] of [[21,1,'20261027-v1',[1,2]],[21,2,'20261028-v2',[1,3]],[21,3,'20261030-v2',[2,3]],[21,4,'20261130-v1',[1,2]],[20,2,'20261203-v2',[2,3]]]){
 const slug='c'+book+'_t'+test;
 install('67-practice-reading_'+slug+'_full_test',slug.replace('_','-')+'-full-reading-'+ver,nums);
}
