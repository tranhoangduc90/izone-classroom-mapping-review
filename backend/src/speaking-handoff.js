import {conversationSnapshot} from './speaking-conversation-snapshot.js';

export const transferMarker='IZONE • TIẾP TỤC BUỔI LUYỆN';

// Share can append a changing three-button menu. Keep the original transcript.
export function tutorReply(text) {
  return text.replace(/\r?\n\r?\n---\r?\n\r?\n(?:Nếu bạn muốn, tôi có thể|If you want, I can):\r?\n\r?\n- [^\r\n]+\r?\n- [^\r\n]+\r?\n- [^\r\n]+\s*$/iu,'');
}

export function componentKey(messages) {
  const last=messages.at(-1);
  const rows=last.role==='assistant'
    ? [...messages.slice(0,-1),{...last,text:tutorReply(last.text)}] : messages;
  return conversationSnapshot({messages:rows}).fingerprint;
}

// Allow one short request and the tutor's reply before the actual handoff.
// Never search arbitrary later messages for a match.
export function hasPreface(rows) {
  return rows[0].role==='user' && /^(?:n[oố]i ti[eế]p|ti[eế]p t[uụ]c|continue)[.!?]*$/iu.test(rows[0].text.trim())
    && rows[1]?.role==='assistant' && rows[2]?.role==='user'
    && rows[2].text.trimStart().startsWith(transferMarker);
}

export async function samePrefix(prior,chain,load) {
  if(!prior)return true;
  const saved=prior.evidence?.continuation || [prior];
  if(!saved.length || saved.length>=chain.length)return false;
  for(const [i,piece] of saved.entries()){
    const next=chain[i];
    if(piece.fingerprint===next.fingerprint)continue;
    const key=next.componentKey || next.fingerprint;
    if((piece.componentKey || piece.fingerprint)===key)continue;
    // Older single-link attempts only stored the raw hash. Use an authenticated
    // snapshot when available. A missing snapshot never overrides a mismatch.
    if(i!==0 || piece.componentKey || saved.length!==1)return false;
    const old=await load(prior.id,prior.fingerprint);
    if(!old || componentKey(old.messages)!==key)return false;
  }
  return true;
}
