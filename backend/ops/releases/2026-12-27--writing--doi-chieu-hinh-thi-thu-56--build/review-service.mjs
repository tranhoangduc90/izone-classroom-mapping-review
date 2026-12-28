// Lab only. auth is issued by the teacher route, never taken from the body.
const text=v=>typeof v==='string' && v.trim()!=='';
export async function reviewAction({action,body,auth,store}) {
  const keys=['examId','classId','studentId','attemptId'];
  if(action==='confirm')keys.push('snapshot');
  if(action==='confirm'||action==='receipt')keys.push('receipt');
  if(!['preview','confirm','receipt'].includes(action) ||
     !text(auth?.subject)||!text(auth.email)||!Array.isArray(auth.classIds)||
     !body || Object.getPrototypeOf(body)!==Object.prototype ||
     Object.keys(body).length!==keys.length || !keys.every(k=>Object.hasOwn(body,k)&&text(body[k])) ||
     !auth.classIds.includes(body.classId) ||
     !/^mock-test-k56-[a-z0-9]{1,32}$/.test(body.examId) ||
     (action!=='preview'&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(body.receipt)) ||
     (action==='confirm'&&!/^[0-9a-f]{64}$/.test(body.snapshot))) throw Error('REVIEW_INVALID');
  return store[action](body,auth);
}
