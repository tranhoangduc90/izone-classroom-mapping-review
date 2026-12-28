import {createHash} from 'node:crypto';

// Called only after the normal teacher detail query has authorized this class.
export async function personalAccess(detail, req, pool, family) {
  if(!Object.hasOwn(detail,'reviewAttempt')&&!Object.hasOwn(detail,'personalReview')&&!Object.hasOwn(detail,'publishedAttempt')&&!Object.hasOwn(detail,'personalReceipt'))return detail;
  const {reviewAttempt,personalReview,publishedAttempt,personalReceipt,...visible}=detail;
  const schema=family==='k56'?'assessment_k56':family==='k67'?'assessment':null;
  const validId=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x);
  if(!schema||!pool||req.authSource!=='session'||!req.teacherSessionToken)return visible;
  const email=req.reviewer?.email;
  if(typeof email!=='string'||!email.trim())return visible;
  const reviewerKey=createHash('sha256').update('writing-review:'+email.trim().toLowerCase()).digest('hex');
  if(Object.hasOwn(detail,'publishedAttempt')){
    if(!validId(publishedAttempt)||reviewAttempt!==undefined||(Object.hasOwn(detail,'status')&&detail.status!=='ready')||detail.reviewUnavailable)return visible;
    try{
      const digest=createHash('sha256').update(req.teacherSessionToken).digest();
      const {rows}=await pool.query('SELECT '+schema+'.writing_personal_published($1,$2) AS value',[publishedAttempt,digest]);
      const receipt=rows[0].value;
      if(validId(receipt))return {...visible,personalReceipt:{family,attempt:publishedAttempt,receipt,reviewerKey}};
    }catch{}
    return visible;
  }
  if(detail.reviewUnavailable||detail.status!=='review_required'||detail.reviewReason!=='short_high'||
    !validId(reviewAttempt))return visible;
  try{
    const digest=createHash('sha256').update(req.teacherSessionToken).digest();
    const {rows}=await pool.query('SELECT '+schema+'.writing_personal_preview($1,$2) AS value',[reviewAttempt,digest]);
    const doc=rows[0].value;
    const slug=doc.snapshot.slug;
    const tasks=family==='k56'
      ? (slug==='term-test-1-k56'?[2]:slug==='term-test-2-k56'?[1]:[])
      : (slug==='term-test-1'?[2]:slug==='term-test-2'?[1,2]:[]);
    if(!tasks.includes(detail.taskNumber)||Object.keys(doc.snapshot.tasks).length!==tasks.length||
      !Array.isArray(doc.items)||doc.items.length!==tasks.length||
      !tasks.every((n,i)=>doc.items[i]?.task===n&&Object.hasOwn(doc.snapshot.tasks,n)))return visible;
    if(doc.snapshot.attempt!==reviewAttempt||doc.snapshot.tasks[detail.taskNumber]?.held!==true)return visible;
    const item=doc.items.find(i=>i.task===detail.taskNumber);
    if(!item||!Number.isSafeInteger(item.words)||item.words<=0||
      item.words>=(item.task===1?75:125)||typeof item.prompt!=='string'||!item.prompt.trim()||
      typeof item.essay!=='string'||!item.essay.trim()||item.essay!==detail.essay||item.words!==detail.wordCount||item.prompt!==detail.prompt)return visible;
    const {class:classId,student}=doc.snapshot;
    if(!Number.isSafeInteger(classId)||classId<=0||!Number.isSafeInteger(student)||student===0||
      (Object.hasOwn(detail,'student')&&detail.student!==student)||
      (Object.hasOwn(detail,'class')&&detail.class!==classId)||
      (Object.hasOwn(detail,'slug')&&detail.slug!==slug))return visible;
    return {...visible,personalReview:{attempt:reviewAttempt,family,reviewerKey,class:classId,student,slug}};
  }catch{
    return visible;
  }
}
