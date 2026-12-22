import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {validateAiImportResult} from '../src/learning-ai-import.js';
function parse(text,prompt,extra={}){
 const requestId=randomUUID(),sourceHash=createHash('sha256').update(text).digest('hex');
 const question={kind:'exercise',type:'short_answer',prompt,sourceQuote:prompt,...extra};
 const r=validateAiImportResult({requestId,sourceHash,questions:[question]},{text,sourceHash,requestId});
 const q=r.payload.definition.blocks[0].items[0];
 return {q,key:r.payload.gradingKey.items[q.itemVersionId],coverage:r.coverage};
}
test('open reference cannot become exact',()=>{
 const prompt='4. Rewrite this sentence.',answerQuote='Đáp án tham khảo: Sample',sourceQuote=prompt+'\n'+answerQuote;
 assert.equal(parse(sourceQuote,prompt,{sourceQuote,answerQuote,acceptedAnswers:['Sample']}).q.maxScore,0);
});
test('table, missing question and skill',()=>{
 const p='1. Which continent?';
 const r=parse('Listening\n'+p+'\n2. Another question?\nAnswer key\n1. Europe',p);
 assert.deepEqual(r.key.accepted,['Europe']);assert.deepEqual(r.coverage.missing,['2']);assert.deepEqual(r.q.skillCodes,['listening']);
});
test('two slots retain order',()=>{
 const p='3. More ___ half ___ total. (2 points)';
 const r=parse(p+'\nĐáp án\n3. (1) than (2) the',p);
 assert.deepEqual(r.key.acceptedBySlot,[['than'],['the']]);assert.equal(r.q.maxScore,2);
});
test('recover only explicit numbered slots and preserve reference mode',()=>{
 const prompt='1. A short question?';
 const r=parse(prompt+'\n2. Complete ___ and ___ (2 points)\nAnswer: (1) a (2) b',prompt);
 assert.deepEqual(r.coverage.missing,[]);assert.equal(r.coverage.evidence.length,2);
});
test('skill with task number still reaches review',()=>{
 const p='1. What do you think?';
 assert.deepEqual(parse(p,p,{skill:'Writing Task 1'}).q.skillCodes,['writing']);
});
