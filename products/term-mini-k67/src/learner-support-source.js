import {createHash} from 'node:crypto';
import {readK67NativeAssessments} from './learner-support-native.js';
import {projectK67TestScores} from './learner-support-scores.js';
import {k67SupportTests} from './learner-support-policy.js';

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

function equalBand(native, official) {
  return native === '<2.5' ? Number(official) < 2.5
    : Number(native) === Number(official);
}

export function selectK67OfficialAssessment(test, native, portal) {
  if (!native || !portal || native.status === 'unavailable' || portal.status === 'unavailable') {
    return {status: 'unavailable'};
  }

  // A confirmed revocation or a newly submitted unfinished exam takes precedence
  // over stale copies of its earlier grades in the gradebook.
  if (native.status === 'revoked' || native.status === 'pending') return native;
  if (native.status === 'missing') return portal;

  const evidence = hash([native.revision, portal.revision]);
  if (portal.status === 'conflict') return {status: 'conflict', revision: evidence};
  if (native.status !== 'verified' || portal.status !== 'verified') {
    return {
      ...native, revision: evidence,
      ...(native.status === 'verified' ? {stage: 'native_final_portal_pending'} : {}),
    };
  }

  const differs = test.skills.filter(skill => !equalBand(native.grades[skill].band, portal.grades[skill].band));
  if (differs.length && !differs.every(skill => portal.grades[skill].retake)) {
    return {status: 'conflict', revision: evidence};
  }
  // The gradebook's published value can supply an exact numeric value for
  // native display bands and the officially selected separate retake.
  return {...portal, revision: evidence};
}

export function createK67CombinedSupportSource(portal, pool) {
  return {
    readScope: () => portal.readScope(),
    async readClass(classId, scope) {
      const confirmed = await portal.readClass(classId, scope);
      const ids = confirmed.students.map(student => student.contactId);
      const native = await readK67NativeAssessments(pool, classId, ids);
      return {
        ...confirmed,
        students: confirmed.students.map(student => ({
          contactId: student.contactId,
          tests: Object.fromEntries(k67SupportTests.map(test => {
            const nativeTest = native.get(student.contactId)?.[test.slug];
            const portalTest = student.tests[test.slug];
            const selected = selectK67OfficialAssessment(test, nativeTest, portalTest);
            return [test.slug, selected.status === 'unavailable' ? selected : {
              ...selected,
              scoreProgress: projectK67TestScores(test, selected, nativeTest, portalTest, equalBand),
            }];
          })),
        })),
      };
    },
  };
}
