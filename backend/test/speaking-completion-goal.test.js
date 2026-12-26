import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeChatbotCompletion,validateCompletion} from '../src/speaking-completion-policy.js';

test('recognizes final mastery confirmation before optional additional practice',async()=>{
  const messages=[{role:'assistant',text:'Bạn đã hoàn thành Bước 1 và Bước 2. Bước 3 cần trả lời hai câu Part 1.'},
    {role:'user',text:'I like reading, swimming and cooking.'},
    {role:'assistant',text:'Bạn đã đạt tiêu chí của Bước 3: trả lời hai câu hỏi Part 1 với tối đa một lỗi nhỏ về từ nối.\n\nBạn muốn luyện thêm một câu nữa không?'}];
  const result=await analyzeChatbotCompletion(messages,'Liệt kê với and, or',async(_url,options)=>{
    const prompt=JSON.parse(options.body).prompt;
    const candidates=JSON.parse(prompt.split('CÁC LỜI ỨNG VIÊN (vẫn phải phân biệt ví dụ và kết thúc bước nhỏ):\n\n')[1].split('\n\nNGỮ CẢNH HỘI THOẠI:')[0]);
    const final=candidates.find(c=>c.quote.includes('đạt tiêu chí'));
    return {ok:true,json:async()=>({text:JSON.stringify(final?{completed:true,matched:true,confidence:.99,scope:'whole_practice',candidateId:final.id}:{completed:false,confidence:1})})};
  });
  assert.equal(result.completed,true);
  assert.equal(validateCompletion(messages,result).message,3);
});

test('a step goal followed by required practice is not whole-practice completion',()=>{
  const messages=[{role:'assistant',text:'Bạn đã đạt mục tiêu Bước 2. Bây giờ chuyển sang Bước 3 luyện Part 1.'}];
  assert.throws(()=>validateCompletion(messages,{completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote:messages[0].text}),/COMPLETION_STEP_ONLY/);
});

test('worded early-step completion cannot pass when a required Part 3 task follows',()=>{
  const quote='Bạn đã hoàn thành cả ba bước đầu tiên!';
  const messages=[{role:'assistant',text:quote+'\n\n## Bước 4: Thực hành tự do với IELTS Speaking Part 3\nWhat can people do to stay healthy?\nHãy trả lời bằng 4–6 câu. Đến lượt bạn!\n\nNếu bạn muốn, tôi có thể cho thêm gợi ý.'}];
  assert.throws(()=>validateCompletion(messages,{completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote}),/COMPLETION_STEP_ONLY/);
});

test('early-step candidates are removed before AI so a late optional menu cannot override the required task',async()=>{
  const messages=[{role:'assistant',text:'Bạn đã hoàn thành cả ba bước đầu tiên!\n\n## Bước 4: Thực hành tự do với Part 3\nWhy should people exercise?\nĐến lượt bạn!\n\nNếu bạn muốn, tôi có thể đưa thêm gợi ý.'}];
  const result=await analyzeChatbotCompletion(messages,'Cấu trúc song song',async()=>{throw Error('AI_MUST_NOT_APPROVE_EARLY_STEP');});
  assert.equal(result.completed,false);
});

test('completed points do not replace a required whole-answer repetition',()=>{
  const quote='Bạn đã hoàn thành 2 điểm làm rõ và một câu phát triển tổng quan.';
  const messages=[{role:'assistant',text:quote+'\n\nHãy ghép toàn bộ thành một câu trả lời hoàn chỉnh. Nhiệm vụ: hãy nói lại toàn bộ câu trả lời từ đầu đến cuối. Your turn!'}];
  assert.throws(()=>validateCompletion(messages,{completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote}),/COMPLETION_STEP_ONLY/);
});

test('an explicit whole-practice confirmation survives a later change of mind',()=>{
  const quote='Bạn đã hoàn thành toàn bộ bài luyện hôm nay.';
  const messages=[{role:'assistant',text:quote},{role:'assistant',text:'Bây giờ sang Bước 4 luyện Part 3. Why do people travel?'}];
  assert.equal(validateCompletion(messages,{completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote}).message,1);
});

const finalQuote='Bạn đã hoàn thành cả 4 bước luyện tập!';
const finalSummary='# 5. Tổng kết toàn bộ buổi luyện tập\n\n<title>'+finalQuote+'</title>\n\n**Bước 3 — IELTS Speaking Part 1**\n\nĐã thực hành 2 câu hỏi và sử dụng từ nối hợp lý.\n\n**Bước 4 — IELTS Speaking Part 3**\n\nĐã trình bày ưu điểm, nhược điểm và quan điểm cá nhân.\n\nNếu bạn muốn, tôi có thể tạo thêm câu hỏi luyện tập.';

test('a past-tense Part 1/Part 3 recap does not invalidate completion of all four steps',async()=>{
  const messages=[{role:'assistant',text:finalSummary}];
  const result=await analyzeChatbotCompletion(messages,'Bổ sung từ nối giữa các câu',async(_url,options)=>{
    const prompt=JSON.parse(options.body).prompt;
    const candidates=JSON.parse(prompt.split('CÁC LỜI ỨNG VIÊN (vẫn phải phân biệt ví dụ và kết thúc bước nhỏ):\n\n')[1].split('\n\nNGỮ CẢNH HỘI THOẠI:')[0]);
    const final=candidates.find(c=>c.quote.includes(finalQuote));
    assert.ok(final,'the actual final confirmation must reach the AI');
    return {ok:true,json:async()=>({text:JSON.stringify({completed:true,matched:true,confidence:.99,scope:'whole_practice',candidateId:final.id})})};
  });
  assert.equal(validateCompletion(messages,result).scope,'whole_practice');
});

test('a real new mandatory question after a recap is still a required task',()=>{
  const text=finalSummary.replace('Nếu bạn muốn, tôi có thể tạo thêm câu hỏi luyện tập.','## Bước 5: Thực hành Part 3\nWhy do people shop online?\nHãy trả lời câu hỏi bắt buộc này.');
  assert.throws(()=>validateCompletion([{role:'assistant',text}],{completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote:finalQuote}),/COMPLETION_STEP_ONLY/);
});

for(const marker of ['4.', '4\\.']) {
  for(const separate of [false,true]) {
    test('required numbered step '+marker+' after completion, separate='+separate,async()=>{
      const quote='Bạn đã hoàn thành Bước 3!';
      const task='## '+marker+' Bước 4: Thực hành tự do\nGiờ là thử thách cuối cùng.\nWhat would you change?\nHãy trả lời bằng tiếng Anh.';
      const messages=separate?[{role:'assistant',text:quote},{role:'user',text:'OK'},{role:'assistant',text:task}]:
        [{role:'assistant',text:quote+'\n\n'+task}];
      const proof={completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote};
      assert.throws(()=>validateCompletion(messages,proof),/COMPLETION_STEP_ONLY/);
      let calls=0;
      const result=await analyzeChatbotCompletion(messages,'speaking',async()=>{calls++;throw Error('unexpected analysis');});
      assert.equal(calls,0);
      assert.equal(result.completed,false);
    });
  }
  test('numbered recap and optional exercise stay valid '+marker,()=>{
    const quote='Bạn đã hoàn thành Bước 3!';
    const proof={completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote};
    for(const text of [
      quote+'\nNếu bạn muốn luyện thêm:\n## '+marker+' Bước 4: Thực hành tự do\nWhy?',
      '# Tổng kết toàn bộ buổi học\n'+quote+'\n'+marker+' **Bước 3 — IELTS Speaking Part 1**\nĐã trả lời hai câu.'
    ]) assert.equal(validateCompletion([{role:'assistant',text}],proof).quote,quote);
  });
}

test('numbered past practice inside a whole summary is not a new assignment',()=>{
  const quote='Bạn đã hoàn thành Bước 4!';
  const text='# Tổng kết toàn bộ buổi học\n'+quote+'\n## 4. Bước 4: Thực hành tự do\nĐã trả lời đầy đủ.';
  const proof={completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote};
  assert.equal(validateCompletion([{role:'assistant',text}],proof).quote,quote);
  assert.throws(()=>validateCompletion([{role:'assistant',text:text+'\n## 5. Bước 5: Luyện Part 3\nWhy?\nHãy trả lời.'}],proof),/COMPLETION_STEP_ONLY/);
});

test('a numbered exercise after reading the prompt is still required',()=>{
  const quote='Bạn đã hoàn thành Bước 3!';
  const proof={completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote};
  for(const text of [
    quote+'\n## 4. Bước 4: Thực hành tự do\nĐã đọc đề.\nWhat would you change?',
    '# Tổng kết toàn bộ buổi học\n'+quote+'\n## 4. Bước 4: Thực hành tự do\nĐã trả lời câu đầu.\nHãy trả lời câu cuối.'
  ]) assert.throws(()=>validateCompletion([{role:'assistant',text}],proof),/COMPLETION_STEP_ONLY/);
});

test('numbered recap cannot mask a remaining task under a note heading',()=>{
  const quote='Bạn đã hoàn thành Bước 4!';
  const prefix='# Tổng kết toàn bộ buổi học\n'+quote+'\n## 4. Bước 4: Thực hành tự do\n';
  const proof={completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote};
  const verify=suffix=>validateCompletion([{role:'assistant',text:prefix+suffix}],proof);
  for(const suffix of [
    'Đề mới\nĐã trả lời đầy đủ.',
    'Đã trả lời câu đầu.\nHãy   trả lời câu cuối.',
    'Đã trả lời đầy đủ.\n## Ghi chú\nHãy trả lời câu cuối.',
    'Đã trả lời đầy đủ.\n# Ghi chú\nHãy trả lời câu cuối.'
  ]) assert.throws(()=>verify(suffix),/COMPLETION_STEP_ONLY/);
  assert.equal(verify('Đã   trả lời đầy đủ.').quote,quote);
  assert.equal(verify('Đã trả lời đầy đủ.\nNếu bạn muốn luyện thêm, hãy trả lời: Why?').quote,quote);
});
