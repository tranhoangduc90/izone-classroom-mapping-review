import {createHash} from 'node:crypto';
import {k67SupportTests} from './learner-support-policy.js';

const k67 = '5';
const idsBySkill = {
  'term-test-2': {listening: '16', reading: '17', writing: '18'},
  'term-test-1': {listening: '13', reading: '14', writing: '15'},
  'mini-test-lesson-5': {listening: '39', reading: '38'},
};
// Confirm every slot the K67 gradebook can automatically materialize before reading it.
const requiredSlots = ['13', '14', '15', '16', '17', '18', '19', '38', '39'];
const idOf = value => {
  const valid = (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,18}$/u.test(String(value));
  return valid ? String(value) : null;
};
const versionOf = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const validBand = value => (typeof value === 'number' || typeof value === 'string') &&
  /^(?:[0-8](?:[.][05]0*)?|9(?:[.]0+)?)$/u.test(String(value));

async function readList(read, path, params) {
  const size = 50;
  const limit = 40;
  const all = [];
  let total;
  for (let page = 1; page <= limit; page++) {
    const search = new URLSearchParams({...params, page: String(page), page_size: String(size)});
    const response = await read(path + '?' + search.toString());
    const rows = response?.data;
    if (!Array.isArray(rows) || !Number.isSafeInteger(response.total) || response.total < 0 ||
        (total !== undefined && response.total !== total) ||
        rows.length !== Math.min(size, response.total - all.length)) {
      throw new Error('K67_SUPPORT_PORTAL_INCOMPLETE_PAGE');
    }
    total = response.total;
    all.push(...rows);
    if (all.length === total) return all;
  }
  throw new Error('K67_SUPPORT_PORTAL_PAGE_LIMIT');
}

function slotMap(slots, classId) {
  const result = new Map();
  for (const row of slots) {
    const courseTestId = String(row.course_test_id);
    if (!requiredSlots.includes(courseTestId)) continue;
    const id = idOf(row.id);
    if (!id || String(row.course_class_id) !== classId || Number(row.max_grade) !== 9 || result.has(courseTestId)) {
      throw new Error('K67_SUPPORT_GRADEBOOK_SLOT_AMBIGUOUS');
    }
    result.set(courseTestId, id);
  }
  return result;
}

function verifiedRoster(registrations, classId) {
  const enrolled = new Map();
  for (const registration of registrations) {
    if (String(registration.course_class_id) !== classId || !idOf(registration.id) ||
        typeof registration.status !== 'string') throw new Error('K67_SUPPORT_REGISTRATION_INVALID');
    if (registration.status !== 'on_going') continue;
    const contactId = idOf(registration.contact?.id);
    if (!contactId || enrolled.has(contactId)) throw new Error('K67_SUPPORT_ROSTER_AMBIGUOUS');
    enrolled.set(contactId, idOf(registration.id));
  }
  return enrolled;
}

function readGrade(rows, slot, contactId) {
  if (!rows.length) return {state: 'missing'};
  if (rows.length !== 1) return {state: 'conflict'};
  const [row] = rows;
  if (row.grade === null || row.grade === undefined || row.grade === '') return {state: 'missing'};
  const records = row.meta?.records ?? [];
  if (!idOf(row.id) || !validBand(row.grade) || !Array.isArray(records) || records.length > 2 ||
      records.some(record => !record?.id || (record.student_id != null && String(record.student_id) !== contactId) ||
        (record.class_test_id != null && String(record.class_test_id) !== slot))) return {state: 'conflict'};

  const final = records.filter(record => validBand(record.grade) && Number(record.grade) === Number(row.grade));
  if (records.some(record => validBand(record.grade)) && !final.length) return {state: 'conflict'};
  const retake = records.length === 2 && records[0].id !== records[1].id &&
    Number(records[0].grade) !== Number(row.grade) && final.includes(records[1]);
  return {
    state: 'final', band: Number(row.grade), receipt: String(row.id),
    retake, revision: versionOf([row.id, row.grade, records.map(record => [record.id, record.grade])]),
  };
}

function examsForStudent(book, slots, contactId) {
  const gradeRows = book.student_test_grades.filter(row => String(row.student_id) === contactId);
  return Object.fromEntries(k67SupportTests.map(test => {
    const skills = test.skills.map(skill => {
      const slot = slots.get(idsBySkill[test.slug][skill]);
      const grade = readGrade(gradeRows.filter(row => String(row.class_test_id) === slot), slot, contactId);
      return [skill, grade];
    });
    const states = skills.map(([, grade]) => grade.state);
    const status = states.includes('conflict') ? 'conflict'
      : states.every(value => value === 'final') ? 'verified'
      : states.every(value => value === 'missing') ? 'missing' : 'pending';
    const observation = {status, revision: versionOf(skills), displaySkills: Object.fromEntries(skills)};
    if (status === 'verified') {
      observation.grades = Object.fromEntries(skills.map(([skill, grade]) => [
        skill, {band: grade.band, receipt: grade.receipt, status: 'final', retake: grade.retake},
      ]));
    }
    return [test.slug, observation];
  }));
}

export function createK67PortalSupportSource(read) {
  return {
    async readScope() {
      const classes = await readList(read, '/course-classes', {course_id: k67, status: 'on_going'});
      const pairs = classes.map(row => {
        const id = idOf(row.id);
        if (!id || String(row.course_id) !== k67 || row.status !== 'on_going') {
          throw new Error('K67_SUPPORT_PORTAL_SCOPE_INVALID');
        }
        return [id, row.updated_at ?? null];
      }).sort(([a], [b]) => a.localeCompare(b));
      return {
        activeClassIds: pairs.map(([id]) => id),
        revision: versionOf(pairs),
        complete: true,
      };
    },
    async readClass(classId, scope) {
      const path = '/course-classes/' + encodeURIComponent(classId);
      const registrations = await readList(read, path + '/class-registrations', {});
      const roster = verifiedRoster(registrations, classId);
      const catalog = await readList(read, '/class-tests', {course_class_id: classId});
      const before = slotMap(catalog, classId);
      if (before.size !== requiredSlots.length) throw new Error('K67_SUPPORT_GRADEBOOK_SLOT_MISSING');
      const book = await read(path + '/student-tests');
      if (String(book?.course_class_id) !== classId || !Array.isArray(book.class_tests) ||
          !Array.isArray(book.class_registrations) || !Array.isArray(book.student_test_grades)) {
        throw new Error('K67_SUPPORT_GRADEBOOK_INVALID');
      }
      const after = slotMap(book.class_tests, classId);
      if (requiredSlots.some(id => before.get(id) !== after.get(id))) {
        throw new Error('K67_SUPPORT_GRADEBOOK_SLOT_CHANGED');
      }
      const exactMembers = book.class_registrations.filter(row => roster.has(String(row.contact?.id)));
      if (exactMembers.length !== roster.size || new Set(exactMembers.map(row => String(row.contact.id))).size !== roster.size ||
          exactMembers.some(row => !row.class_registration || String(row.class_registration.course_class_id) !== classId ||
            String(row.class_registration.id) !== roster.get(String(row.contact.id)) ||
            row.class_registration.status !== 'on_going')) {
        throw new Error('K67_SUPPORT_GRADEBOOK_ROSTER_CHANGED');
      }
      return {
        classId, scopeRevision: scope.revision, complete: true,
        students: [...roster.keys()].map(contactId => ({contactId, tests: examsForStudent(book, after, contactId)})),
      };
    },
  };
}
