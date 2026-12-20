import test from 'node:test';
import assert from 'node:assert/strict';
import {buildResume} from '../src/speaking-resume.js';
import {joinSpeakingShares} from '../src/speaking-share-reader.js';
const url=i=>'https://chatgpt.com/share/'+String(i).padStart(32,'0');
const user=text=>({role:'user',text}),bot=text=>({role:'assistant',text});
const start='Bạn là gia sư IELTS Speaking. \r\n'+'Gợi ý, không làm thay. '.repeat(14);
const ask='Em đã làm xong câu đầu tiên, hãy tiếp tục phân tích các từ khóa trong câu hỏi thứ hai.';
const a={messages:[user(start),bot('Ready?'),user('I play the piano every evening.'),bot(ask)]};
const summary=async()=>({progress:'1',feedback:'Có ví dụ',watch:'Nói lại',next:'2'});
const build=(rows,links=url(1))=>buildResume(links,{read:async()=>rows,summary});
test('original, feedback and final question preserved; transfer is excluded from evidence even after two joins',async()=>{
 const first=await build(a);
 assert.ok(first.message.includes(start));assert.ok(first.message.endsWith(ask));
 const b={messages:[user(first.message),bot(ask),user('My favourite genre is jazz.'),bot('Bây giờ hãy thử nói lại câu trả lời này bằng một cách khác để tránh lặp từ.') ]};
 const joined=joinSpeakingShares([a,b]);
 const second=await build(joined,url(1)+' '+url(2));
 assert.ok(second.message.includes(start));assert.ok(!second.message.includes(first.message));
 const c={messages:[user(second.message),bot('Try again.'),user('I prefer acoustic jazz.'),bot('Good!')]};
 const all=joinSpeakingShares([a,b,c]);
 assert.equal(all.messages.length,10);
 assert.ok(all.messages.every(m=>!m.text.includes('IZONE •')));
 await assert.rejects(build(b));
});
test('block private links, duplicate URLs, missing prompt, missing feedback, image gap and fourth chat',async()=>{
 for(const bad of [url(1).replace('/share/','/c/'),url(1)+' '+url(1),[1,2,3].map(url).join(' ')])await assert.rejects(build(a,bad));
 for(const messages of [a.messages.slice(1),a.messages.slice(0,-1),[user('Hi'),...a.messages.slice(1)],a.messages.slice(0,2)])await assert.rejects(build({messages}));
 await assert.rejects(build({segments:[a]}));
});
test('reject an incomplete summary',async()=>{
 await assert.rejects(buildResume(url(1),{read:async()=>a,summary:async()=>({})}));
});
