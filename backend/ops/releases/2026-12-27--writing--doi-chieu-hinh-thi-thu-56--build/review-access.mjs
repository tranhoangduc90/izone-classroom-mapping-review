// Server-side, after checking teacher scope and the selected sitting.
export function reviewAccess(owner,token,allocation,now,sha) {
  if (allocation?.policy!=='figure-1'||token?.kind!=='teacher'||
      !Number.isSafeInteger(token.expires)||token.expires<=now||
      typeof owner?.email!=='string'||!owner.email.trim()||owner.email!==token.account||
      typeof owner.subject!=='string'||!owner.subject.trim()||owner.subject!==token.subject) return null;
  return {examId:allocation.examId,imageSha:allocation.imageSha,
    accountKey:sha(JSON.stringify([token.account,token.subject])),enabled:owner.enabled===true};
}
