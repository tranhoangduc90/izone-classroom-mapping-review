import test from 'node:test';
import assert from 'node:assert/strict';
import {examPolicy, sumBands, finalHalf} from '../src/writing-policy.js';

const error = (fn, message) => assert.throws(fn, {name:'Error', message});
// Independent exact rational oracle: choose nearest candidate in {0,.5,...,9}
// by BigInt cross-multiplied distance. Later candidate wins exact ties.
function oracle(a, b) {
  const numerator = b === undefined ? BigInt(a) : BigInt(a) + 2n*BigInt(b);
  const denominator = b === undefined ? 8n : 24n;
  let best, distance;
  for (let h=0n; h<=18n; h++) {
    const delta = 2n*numerator-h*denominator;
    const d = delta < 0n ? -delta : delta;
    if (distance === undefined || d <= distance) { best=h; distance=d; }
  }
  return Number(best)/2;
}
function criteria(task, sum) {
  let remaining = sum;
  return [task===1?'TA':'TR','CC','LR','GRA'].map(code => {
    const units = Math.min(18, remaining); remaining -= units;
    return {code, bandScore:units/2};
  });
}
for (let a=0; a<=72; a++) test(`single ${a}`, () => {
  assert.equal(finalHalf([a]), oracle(a));
  for (const task of [1,2]) {
    const c=criteria(task,a);
    assert.equal(sumBands(task,c),a);
    assert.equal(finalHalf([sumBands(task,c)]),oracle(a));
  }
});
for (let a=0; a<=72; a++) for (let b=0; b<=72; b++) test(`ordered pair task1=${a} task2=${b}`, () => {
  const one=sumBands(1,criteria(1,a)), two=sumBands(2,criteria(2,b));
  assert.equal(finalHalf([one,two]),oracle(a,b));
});

test('all criterion half bands, normalization, permutations and immutability', () => {
  for (const task of [1,2]) for (let half=0;half<=18;half++) {
    const c=criteria(task,0).map(x=>({...x,code:` ${x.code.toLowerCase()} `,bandScore:half/2}));
    const before=structuredClone(c);
    assert.equal(sumBands(task,c),4*half);
    assert.deepEqual(c,before);
    const permute = xs => xs.length ? xs.flatMap((x,i)=>permute(xs.filter((_,j)=>j!==i)).map(rest=>[x,...rest])) : [[]];
    for (const p of permute(c)) assert.equal(sumBands(task,p),4*half);
  }
});
test('invalid task and criteria shape', () => {
  for (const task of [undefined,null,false,true,'1','2',0,3,-1,1.5,NaN,Infinity,{},[],1n]) error(()=>sumBands(task,criteria(1,0)),'WRITING_INVALID_TASK');
  for (const c of [undefined,null,{},'abcd',[],[{}],[{},{},{}],Array(5)]) error(()=>sumBands(1,c),'WRITING_INVALID_TASK');
});
test('invalid codes and native code type errors', () => {
  for (const task of [1,2]) {
    for (const code of ['', ' ', 'XX', task===1?'TR':'TA',undefined,null]) {
      const c=criteria(task,0); c[0].code=code;
      error(()=>sumBands(task,c),'WRITING_INVALID_CODE');
    }
    for (const item of [null,undefined,{}, {code:'CC',bandScore:0}]) {
      const c=criteria(task,0); c[0]=item;
      error(()=>sumBands(task,c),'WRITING_INVALID_CODE');
    }
    for (const code of [1, true, {}, [], Symbol('code'),1n]) {
      const c=criteria(task,0); c[0].code=code;
      assert.throws(()=>sumBands(task,c),TypeError);
    }
  }
});
test('invalid band types, nonfinite, ranges and fractions in every position', () => {
  for (const task of [1,2]) for (let i=0;i<4;i++) for (const band of [undefined,null,false,true,'0','9',{},[],1n,Symbol('band'),NaN,Infinity,-Infinity,-.5,9.5,.25,8.75,Number.MIN_VALUE]) {
    const c=criteria(task,0); c[i].bandScore=band;
    error(()=>sumBands(task,c),'WRITING_INVALID_BAND');
  }
});
test('invalid final counts and sum types/ranges in both positions', () => {
  for (const sums of [[],[0,0,0],Array(4)]) error(()=>finalHalf(sums),'WRITING_INVALID_COUNT');
  for (const n of [undefined,null,false,true,'0',{},[],1n,Symbol('sum'),NaN,Infinity,-Infinity,-1,73,.5,71.5,Number.MAX_SAFE_INTEGER]) {
    for (const sums of [[n],[n,0],[0,n]]) error(()=>finalHalf(sums),'WRITING_INVALID_SUM');
  }
  assert.throws(()=>finalHalf(null),TypeError);
  assert.throws(()=>finalHalf(undefined),TypeError);
  error(()=>finalHalf({}),'WRITING_INVALID_COUNT');
});
const attempt = slug => ({test_slug:slug,definition_version:3,erp_course_class_id:7});
const exam = slug => ({createdMs:101,activatedMs:100,id:9,slug,version:3,classId:7});
test('absent exam and activation before, equal, after for both slugs; immutable inputs', () => {
  assert.equal(examPolicy(null,undefined),null);
  assert.equal(examPolicy(undefined,undefined),null);
  for (const slug of ['term-test-1','term-test-2']) for (const createdMs of [99,100,101]) {
    const e=Object.freeze({...exam(slug),createdMs}), a=Object.freeze(attempt(slug));
    assert.deepEqual(examPolicy(e,a),createdMs<=100?null:{version:'term-final-half-v2',examId:9,required:slug==='term-test-2'?[1,2]:[2]});
  }
});
test('attempt dates never read and cannot select policy', () => {
  for (const createdMs of [99,100,101]) {
    const a=attempt('term-test-1');
    for (const key of ['createdMs','activatedMs','createdAt','attemptedAt','date']) Object.defineProperty(a,key,{get(){throw new Error('attempt date read');}});
    assert.deepEqual(examPolicy({...exam('term-test-1'),createdMs},a),createdMs<=100?null:{version:'term-final-half-v2',examId:9,required:[2]});
  }
});
test('exam numeric validation including boundaries, before activation too', () => {
  for (const field of ['createdMs','activatedMs','id']) for (const value of [undefined,null,true,'1',{},[],1n,NaN,Infinity,-Infinity,0,-1,1.5,Number.MAX_SAFE_INTEGER+1]) {
    for (const createdMs of [99,101]) error(()=>examPolicy({...exam('term-test-1'),createdMs,[field]:value},attempt('term-test-1')),'WRITING_EXAM_UNVERIFIED');
  }
  assert.equal(examPolicy({...exam('term-test-1'),createdMs:1,activatedMs:1,id:1},attempt('term-test-1')),null);
  assert.deepEqual(examPolicy({...exam('term-test-1'),createdMs:Number.MAX_SAFE_INTEGER,id:Number.MAX_SAFE_INTEGER},attempt('term-test-1')),{version:'term-final-half-v2',examId:Number.MAX_SAFE_INTEGER,required:[2]});
});
test('identity mismatch strictness and invalid slugs, before and after activation', () => {
  for (const slug of ['term-test-1','term-test-2']) for (const createdMs of [99,100,101]) {
    for (const [eKey,aKey] of [['slug','test_slug'],['version','definition_version'],['classId','erp_course_class_id']]) {
      for (const value of [undefined,null,'wrong',0,{},String(exam(slug)[eKey])+' ']) {
        error(()=>examPolicy({...exam(slug),createdMs}, {...attempt(slug),[aKey]:value}),'WRITING_EXAM_UNVERIFIED');
        error(()=>examPolicy({...exam(slug),createdMs,[eKey]:value},attempt(slug)),'WRITING_EXAM_UNVERIFIED');
      }
    }
    for (const [key,value] of [['definition_version','3'],['erp_course_class_id','7']]) error(()=>examPolicy({...exam(slug),createdMs},{...attempt(slug),[key]:value}),'WRITING_EXAM_UNVERIFIED');
  }
  for (const slug of ['', 'term-test-3','TERM-TEST-1',null,undefined,1]) error(()=>examPolicy(exam(slug),attempt(slug)),'WRITING_EXAM_UNVERIFIED');
  assert.throws(()=>examPolicy(exam('term-test-1'),null),TypeError);
});
