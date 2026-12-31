// The version is opt-in. Never reinterpret old assignments.
const modes = ['hidden','immediate','teacher_release'];
export function policyFor(form, block, item) {
  const parent = form.answerReleasePolicy;
  const section = block.releasePolicy ?? 'inherit';
  const own = item.releasePolicy ?? 'inherit';
  if (!modes.includes(parent) || (section !== 'inherit' && !modes.includes(section)) ||
      (own !== 'inherit' && !modes.includes(own))) return 'hidden';
  if (own !== 'inherit') return own;
  if (section !== 'inherit') return section;
  return parent;
}

export function canReview(mode, submitted, opened) {
  return submitted === true && (mode === 'immediate' || (mode === 'teacher_release' && opened === true));
}

