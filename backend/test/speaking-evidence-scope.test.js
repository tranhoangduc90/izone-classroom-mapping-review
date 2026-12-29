import test from 'node:test';
import assert from 'node:assert/strict';
import {stepSummary,analyzeChatbotCompletion,validateCompletion} from '../src/speaking-completion-policy.js';
import {correctionFragment,analyzeDoctorConversation} from '../src/speaking-doctor-worker.js';
test('scope',()=>{
  for(const q of ['# Hoàn thành 4/4 bước\\!', 'Bạn đã hoàn thành 3 / 3 bước.', 'Đã hoàn thành 12/12 bước 🎉']) assert.equal(stepSummary(q),true);
  for(const q of ['Hoàn thành 3/4 bước','Nếu hoàn thành 4/4 bước','Ví dụ Hoàn thành 4/4 bước','Chưa hoàn thành 4/4 bước','Hoàn thành 4/4 bước?','Chúng ta còn thiếu 1 câu để hoàn thành Bước 2']) assert.equal(stepSummary(q),false);
  assert.equal(stepSummary('Đã đạt mục tiêu Bước 3'),undefined);
});
test('fragment',()=>{
  for(const q of ['ÔI, RẤT TUYỆT VỜI! Bạn đã hoàn thành thử thách rồi!', 'Good job!', 'Ngoài ra:', 'Bạn viết:']) assert.equal(correctionFragment(q),false);
  for(const q of ['Use go after I.', 'I goes → I go','Gợi ý: As a result','Bạn thiếu thông tin','A small grammar mistake','Một góp ý nhỏ','Tôi chú ý đến cụm từ','Sai ở đây','Nên dùng go','Cần thêm is','Chưa đúng','tự nhiên hơn','Thay vì go','❌ I goes']) assert.equal(correctionFragment(q),true);
});

test('recap lists past Part 1 work, not a new task',async()=>{
  const quote='# Hoàn thành 4/4 bước\\!';
  const messages=[{role:'assistant',text:'(BƯỚC 2 HOÀN THÀNH: 5/5)'},{role:'user',text:'I work.'},
    {role:'assistant',text:'### Tổng kết buổi học\n\n'+quote+'\n\nBước 4: Speaking Part 1 (2 câu)\n\nBạn muốn luyện thêm không?'}];
  const r=await analyzeChatbotCompletion(messages,'speaking',async (_,o)=>{
    const rows=JSON.parse(JSON.parse(o.body).prompt.split('kết thúc bước nhỏ):\n\n')[1].split('\n\nNGỮ CẢNH')[0]);
    assert.deepEqual(rows.map(c=>c.quote),[quote]);
    return Response.json({text:JSON.stringify({completed:true,matched:true,scope:'whole_practice',confidence:.98,candidateId:rows[0].id})});
  });
  assert.equal(validateCompletion(messages,r).message,3);
});
test('reject praise in both formats, preserve valid sibling without retry',async()=>{
  let calls=0;
  const messages=[{role:'user',text:'I goes home.'},{role:'assistant',text:'Tuyệt vời! Bạn đã hoàn thành rồi!\nUse go after I.'}];
  const rows=await analyzeDoctorConversation('practice',{messages},{exercises:[{id:'a'},{id:'b'},{id:'c'}]},'mock',async (_,o)=>{
    calls++;
    const prompt=JSON.parse(o.body).prompt;
    const learnerRef=prompt.match(/\[(L[a-f0-9]{16}\.1)\]/)[1];
    const [praise,fix]=[...prompt.matchAll(/\[(E[a-f0-9]{16}\.\d+)\]/g)].map(m=>m[1]);
    return Response.json({text:JSON.stringify({confidence:1,matches:[
      {exerciseNumber:1,evidenceRef:praise,learnerRef,reason:'bad'},
      {exerciseNumber:2,evidenceRef:praise,learnerMessage:1,learnerQuote:'I goes',reason:'bad'},
      {exerciseNumber:3,evidenceRef:fix,learnerRef,reason:'verb form'}]})});
  });
  assert.deepEqual(rows.map(r=>r.exerciseId),['c']);
  assert.equal(calls,1);
});test('accept a level-six heading with extra spacing', () => {
  assert.equal(stepSummary('######  Hoàn thành 4/4 bước'), true);
});

test('reject a quoted multi-digit summary with spaces', () => {
  assert.equal(stepSummary('Ví dụ hoàn thành 12 / 12 bước'), false);
});

test('recognize missing steps only at the start', () => {
  const q = 'Còn thiếu 1 câu để hoàn thành bước 2';
  assert.equal(stepSummary(q), false);
  assert.equal(stepSummary('Ví dụ: ' + q), undefined);
});
