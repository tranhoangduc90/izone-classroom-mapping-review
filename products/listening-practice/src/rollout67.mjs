// New attempts only. Existing attempts and reports use their recorded scope.
export function newAttemptGate(raw = process.env.K67_NEW_SCOPES) {
  const rows = JSON.parse(raw || '[]');
  if (!Array.isArray(rows)) throw new Error('Invalid K67 rollout');
  const scope = new Set();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 5 ||
        !row.every(value => typeof value === 'string' && value && value === value.trim()) ||
        !['assignment', 'classroom', 'shared'].includes(row[2])) {
      throw new Error('Invalid K67 target');
    }
    scope.add(JSON.stringify(row));
  }
  return (pack, binding) => {
    if (!pack || !binding || Boolean(binding.assignment_id) === Boolean(binding.classroom_delivery_id)) return false;
    const classroom = Boolean(binding.classroom_delivery_id);
    const owner = classroom ? binding.classroom_course_id : binding.class_id;
    const delivery = classroom ? binding.classroom_delivery_id : binding.assignment_id;
    if (!owner || !delivery || !binding.version) return false;
    // First login creates an assignment under UNIQUE(class_id, content_id).
    // Only a server-verified shared binding may use this alternative key.
    if (!classroom && binding.owner_proof?.mode === 'shared' &&
        binding.document_id === null && binding.content_id &&
        scope.has(JSON.stringify([pack.id, binding.version, 'shared', String(owner), String(binding.content_id)]))) {
      return true;
    }
    return scope.has(JSON.stringify([pack.id, binding.version, classroom ? 'classroom' : 'assignment',
      String(owner), String(delivery)]));
  };
}
let previousScope;
let checkScope;
export function matchNewAttempt(library, binding) {
  if (!library) return null;
  const raw = process.env.K67_NEW_SCOPES || '[]';
  if (raw !== previousScope) {
    checkScope = newAttemptGate(raw);
    previousScope = raw;
  }
  const pack = library.match(binding);
  return checkScope(pack, binding) ? pack : null;
}
