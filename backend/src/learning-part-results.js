import {policyFor,canReview} from './learning-answer-policy.js';
// Only call with server-owned results of an accepted submission. Never expose a
// graded item (including slot verdicts or type statistics) before its release.
export function studentPartResults(definition, graded, opened, surveyIds = new Set()) {
  const sameVersion = graded?.formVersionId === definition.formVersionId;
  const rows = sameVersion && Array.isArray(graded.items) ? graded.items : Array.of();
  const byId = new Map(rows.map(row => [row.itemVersionId, row]));
  const expected = definition.blocks.flatMap(block => block.items.map(item => item.itemVersionId));
  const consistent = new Set(expected).size === expected.length && byId.size === rows.length &&
    rows.every(row => expected.includes(row.itemVersionId));
  return definition.blocks.map(block => {
    const teacherOpened = opened?.includes(block.blockId);
    const modern = definition.answerPolicyVersion === 2;
    const visible = item => {
      if (modern) return item.maxScore > 0 && item.graderType !== 'none' && !surveyIds.has(item.itemVersionId) &&
        canReview(policyFor(definition,block,item),true,teacherOpened);
      if (item.releasePolicy === 'hidden') return false;
      if (teacherOpened || item.releasePolicy === 'immediate') return true;
      if (item.releasePolicy === 'teacher_release') return false;
      return definition.answerReleasePolicy === 'immediate' ||
        (item.maxScore === 0 && surveyIds.has(item.itemVersionId));
    };
    const released = block.items.some(item => item.maxScore > 0 && visible(item)) ||
      block.items.every(visible);
    const result = {blockId:block.blockId, answerRelease:released ? 'released' : 'hidden', items:[]};
    const scored = block.items.filter(item => item.maxScore > 0 && item.graderType !== 'none');
    if (modern) {
      const waiting = scored.filter(i=>policyFor(definition,block,i)==='teacher_release' && !teacherOpened).length;
      const count = scored.filter(visible).length;
      result.reviewCounts = {total:scored.length, visible:count, waiting, hidden:scored.length-count-waiting};
    }
    const entries = scored.map(item => byId.get(item.itemVersionId));
    if (!consistent || scored.some((item,i) => entries[i]?.maxScore !== item.maxScore)) {
      return {...result, status:scored.length ? 'unavailable' : 'unscored'};
    }
    if (entries.some(row => row.verdict === 'pending')) return {...result, status:'pending'};
    if (entries.some(row => !['correct','partial','incorrect'].includes(row.verdict) ||
      !Number.isFinite(row.scoreEarned) || row.scoreEarned < 0 || row.scoreEarned > row.maxScore)) {
      return {...result, status:'unavailable'};
    }
    result.items = block.items.filter(visible)
      .map(item => byId.get(item.itemVersionId)).filter(Boolean);
    if (!entries.length) return {...result, status:'unscored'};
    return {...result,status:'scored',summary:{
      scoreEarned:entries.reduce((total,row) => total + row.scoreEarned, 0),
      maxScore:entries.reduce((total,row) => total + row.maxScore, 0)
    }};
  });
}
