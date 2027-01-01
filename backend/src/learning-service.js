import {deliveryStage} from './learning-delivery-stage.js';
import {makeupWindow} from "./learning-delivery-readiness.js";
import {deliveryRosterSource,rosterProblem} from './learning-delivery-roster.js';
import {lockPortalRosterClass} from './learning-portal-roster-provision.js';
import crypto from 'node:crypto';
import {effectiveItemKind} from './learning-item-kinds.js';
import { readCheckpointAttendance, recordCheckpointAttendance } from './learning-checkpoint-attendance.js';
import {createSpeakingResults} from './learning-speaking-results.js';
import {createJourneyCommentService} from './learning-journey-comments.js';
import {createPinnedCommentSessionValidator,includeStoredCommentSessions,previewUnassignedCommentSessions,readPortalCommentBindings}
  from './learning-comment-portal-session.js';
import { decorateSchedule, matchesConfirmedScheduleSlot } from './learning-schedule-plan.js';
import { reconcileJourneySchedule } from './learning-schedule-reconciliation.js';
import {canRefreshBoundSchedule,currentConfirmedDates} from './learning-schedule-identity.js';
import { lockSubmissionAssignment, readSubmissionWindow, refreshSubmissionDeadline, submissionWindowFromRow } from './learning-submission-deadline.js';
import { buildQuestionAnalytics, fetchQuestionAnalyticsSql, fetchQuestionResponsesSql,
  fetchQuestionAnalyticsWithCheckpointsSql, fetchQuestionResponsesWithCheckpointsSql,
  fetchQuestionAnalyticsWithDraftsSql, fetchQuestionResponsesWithDraftsSql, fetchQuestionResponsesWithDisplayRevisionSql } from './learning-question-analytics.js';
import {applyPortalSubmissionWindow} from './learning-portal-window.js';
import {legacyPortalDelivery,pinLegacyPortalDelivery} from './learning-legacy-portal-delivery.js';
import { buildCourseOverview, fetchCourseOverviewSql, fetchCourseSessionDetailSql, readCourseCurrentRoster, readPortalRosterSources, rosterIsVerified } from './learning-course-overview.js';
import { assignmentPortalSchedule, occupiedPortalTargetsSql, portalAssignmentTargets, isPortalAssignmentOccupied,
  projectPortalJourney,portalCalendar,reservedPortalStorageNumbersSql } from './learning-portal-assignment-schedule.js';
import { withTransaction } from './db.js';
import {readCourseAnalytics} from './learning-course-analytics.js';
import {studentJourneyJitOffSql} from './learning-query-plans.js';
import {
  buildEvidenceEnvelope,
  buildStudentQuizResult,
  buildSubmissionReceipt,
  evaluateCompleteness,
  gradeLearningSubmission,
  sha256,
  stableStringify
} from './learning-domain.js';
import { parseFormDefinition, parseFormGradingKey, parseResponses } from './learning-contracts.js';
import {
  authorizeLearningClassSql,
  authorizeLearningJourneyPlanAssignmentSql,
  authorizeLearningJourneyPlanClassSql,
  authorizeLearningProgressLinkTargetSql,
  authorizeLearningSessionFeedbackTargetSql,
  fetchAssignmentStudentSql,
  fetchLearningBlockReleaseSql,
  releasePartAnswersSql,
  submittedPartsForHistorySql,
  fetchLearningAttemptContextSql,
  fetchLearningAttemptCheckpointsSql,
  fetchLearningAssignmentCheckpointScoresSql,
  fetchLearningFormGradingKeySql,
  fetchLearningLibraryItemsSql,
  fetchLearningRosterForClassSql,
  fetchLearningTeacherDashboardSql,
  fetchLearningTeacherLiveDraftsSql,
  fetchLearningTeacherLiveDraftDeltaSql,
  fetchPublicLearningAssignmentSql,
  fetchPublicLearningAssignmentSnapshotSql,
  fetchPublishedLearningDefinitionSql,
  fetchLearningJourneyContextSql,
  fetchLearningJourneyPlanSql,
  fetchStudentPortalCalendarClassSql,
  fetchLearningSubmissionStatusSql,
  fetchStudentCourseJourneySql,
  fetchLatestLearningSessionFeedbackSql,
  findLearningSessionFeedbackByOperationSql,
  findLearningCheckpointSubmissionSql,
  findLearningProgressAccessByOperationSql,
  findLearningSubmissionSql,
  insertLearningAssignmentBlockReleaseSql,
  insertLearningAssignmentRosterSql,
  insertLearningAssignmentSql,
  insertLearningSessionFeedbackSql,
  insertLearningAttemptSql,
  finalizeLearningSubmissionSql,
  insertLearningFormGradingKeySql,
  insertLearningQuizFormTemplateSql,
  insertLearningFormTemplateSql,
  insertLearningFormVersionSql,
  insertLearningCheckpointSubmissionSql,
  listLearningQuestionLibrarySql,
  listLearningTeacherOptionsSql,
  markLearningReportDeliveredSql,
  overrideLearningAttendanceSql,
  revokeLearningProgressAccessSql,
  rotateLearningProgressAccessSql,
  saveLearningDraftSql,
  saveLearningJourneyPlanSql,
  updateLearningBlockReleaseSql,
  upsertLearningTeacherHumanNoteSql
} from './learning-sql.js';

const vietnamDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'});

export class LearningError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = 'LearningError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function asObject(value) {
  if (!value) return {};
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function legacyPublishConflict(error) {
  if (error.code === '23505' && error.constraint === 'assignment_session_once') {
    throw new LearningError('ASSIGNMENT_SESSION_CONFLICT', 'Buổi này đã có phiếu. Hãy mở phiếu đã phát hành.', 409);
  }
  throw error;
}

function asArray(value) {
  if (!value) return [];
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function studentFeedbackDefinition(definitionInput, override) {
  const definition = parseFormDefinition(asObject(definitionInput));
  return definition.answerPolicyVersion !== 2 && override === 'immediate'
    ? { ...definition, answerReleasePolicy: 'immediate' }
    : definition;
}

function feedbackScope(row) {
  return row.part_scores === true ? row.opened_answers || [] : null;
}

function studentCheckpoint(definition, gradingKey, block, responses, opened) {
  if (!block) return null;
  if (opened === null) return gradeCheckpoint(definition,gradingKey,block,responses);
  const scoped = {...definition, blocks:[block]};
  try {
    const graded = gradeLearningSubmission({definition:scoped, gradingKey, responses:asObject(responses)});
    const result = buildStudentQuizResult(graded, scoped, new Date(), opened);
    return result.parts[0].status === 'unscored' && !result.items.length ? null : result;
  } catch {
    // Score retrieval is separate from the immutable receipt and attendance.
    console.warn(JSON.stringify({type:'progress_log_part_score_unavailable',checkpoint:block.checkpoint}));
    return {answerRelease:'hidden', items:[], parts:[{blockId:block.blockId,status:'unavailable',items:[],answerRelease:'hidden'}]};
  }
}

function gradeCheckpoint(definition, gradingKey, block, responses) {
  const hasSurvey=block?.items.some(item=>effectiveItemKind(item,block)==='survey');
  if (!block || (definition.answerReleasePolicy !== 'immediate' && !hasSurvey)) return null;
  const scopedDefinition = { ...definition, blocks: [block] };
  const result = gradeLearningSubmission({
    definition: scopedDefinition,
    gradingKey,
    responses: asObject(responses)
  });
  return result.summary.maxScore > 0 || hasSurvey
    ? buildStudentQuizResult(result, scopedDefinition, new Date(), null)
    : null;
}

function teacherLiveStudent(value) {
  const student = asObject(value);
  const gradingResult = student.gradingResult ? asObject(student.gradingResult) : null;
  return {
    ...student,
    gradingResult: gradingResult ? {
      ...gradingResult,
      items: asArray(gradingResult.items).map(item => {
        const safe = { ...item };
        delete safe.expectedAnswer;
        delete safe.explanation;
        delete safe.referenceSlots;
        if(safe.slotResults)safe.slotResults=safe.slotResults.map(slot=>{const entry={...slot};delete entry.expectedAnswer;return entry;});
        return safe;
      })
    } : null
  };
}

function assertSingleRow(result, code, message, httpStatus = 404) {
  if (result.rowCount !== 1) throw new LearningError(code, message, httpStatus);
  return result.rows[0];
}

function json(value) {
  return JSON.stringify(value ?? null);
}

function publicAssignment(row, definition) {
  return {
    assignmentId: row.assignment_id,
    publicToken: row.public_token,
    organizationKey: row.organization_key,
    courseCode: row.course_code || null,
    class: { id: row.class_id, name: row.class_name },
    sessionNumber: Number(row.session_number),
    title: row.title,
    opensAt: row.opens_at || null,
    closesAt: row.closes_at || null,
    formVersionId: row.form_version_id,
    definitionHash: row.definition_hash,
    definition,
    blockReleases: asArray(row.block_releases),
    roster: asArray(row.roster),
    rosterVersion: sha256(stableStringify(asArray(row.roster)))
  };
}

function internalResultFromRow(row) {
  return asObject(row.result_json);
}

function parseQuizPublishInput({ title, definition: rawDefinition, gradingKey: rawGradingKey }) {
  let definition;
  let gradingKey;
  try {
    definition = parseFormDefinition(rawDefinition);
    gradingKey = parseFormGradingKey(rawGradingKey);
  } catch {
    throw new LearningError('INVALID_QUIZ_DEFINITION', 'Định nghĩa quiz hoặc grading key không hợp lệ.', 400);
  }
  if (definition.kind !== 'quiz' || definition.answerReleasePolicy !== 'hidden') {
    throw new LearningError('INVALID_QUIZ_DEFINITION', 'Quiz phải là kind quiz và ẩn đáp án.', 400);
  }
  if (definition.title !== title || gradingKey.formVersionId !== definition.formVersionId) {
    throw new LearningError('QUIZ_VERSION_MISMATCH', 'Tiêu đề hoặc grading key không khớp form version.', 400);
  }

  const items = definition.blocks.flatMap(block => block.items);
  const itemById = new Map(items.map(item => [item.itemVersionId, item]));
  for (const [itemVersionId, privateKey] of Object.entries(gradingKey.items)) {
    const item = itemById.get(itemVersionId);
    if (!item || item.graderType === 'none' || item.graderType !== privateKey.graderType) {
      throw new LearningError('GRADING_KEY_MISMATCH', 'Grading key không khớp item quiz.', 400);
    }
  }
  for (const item of items) {
    if (item.graderType === 'none') continue;
    if (item.graderType === 'unordered_group_slot') {
      if (!item.groupId || !gradingKey.groups[item.groupId]) {
        throw new LearningError('GRADING_KEY_MISMATCH', 'Quiz thiếu grading key cho nhóm lựa chọn.', 400);
      }
      continue;
    }
    if (!gradingKey.items[item.itemVersionId]) {
      throw new LearningError('GRADING_KEY_MISMATCH', 'Quiz thiếu grading key cho item.', 400);
    }
  }
  return { definition, gradingKey };
}

function normalizeJourneySessionDates(value) {
  return asArray(value).map(item => ({
    sessionNumber: Number(item.sessionNumber), date: item.date,
    ...(item.erpSessionId ? { erpSessionId: String(item.erpSessionId) } : {})
  }));
}

function normalizeJourneyTestSources(value) {
  return asArray(value).map(item => ({
    sessionNumber: Number(item.sessionNumber), testSlug: String(item.testSlug)
  }));
}

// These fingerprints are hints for a single authorized browser. All inputs, including
// revocation, new test results, comments and Portal data, are checked on every read.
function addJourneyVersions(journey,skillsVersion){
  const {skillForms,portalSchedule,sessions,...rest}=journey;
  const stable=(key,value)=>['serverNow','capturedAt','checkedAt','generatedAt','scheduleCheckedAt','refreshInMs'].includes(key)?undefined:value;
  const calendar=portalSchedule?{entries:portalSchedule.entries,links:portalSchedule.links,
    version:portalSchedule.version,stale:portalSchedule.stale}:null;
  const dataVersion=sha256(JSON.stringify({...rest,calendar,
    sessions:sessions.map(({sessionComment,...item})=>item)},stable));
  const commentsVersion=sha256(JSON.stringify(sessions.map(item=>[item.sessionNumber,item.sessionComment])));
  return {...journey,skillsVersion,dataVersion,commentsVersion,
    version:sha256(JSON.stringify([dataVersion,commentsVersion,skillsVersion]))};
}

function buildStudentCourseJourney(row) {
  const sessions = asArray(row.sessions).map(({submissionWindowSource,...session})=>({...session,
    ...(submissionWindowSource?{submissionWindow:submissionWindowFromRow(submissionWindowSource)}:{})}));
  const reports = asArray(row.reports);
  const attendedStatuses = new Set(['self_confirmed', 'teacher_confirmed']);
  return {
    schemaVersion: 'StudentCourseJourneyV1',
    student: { studentRef: row.student_ref, name: row.student_name },
    class: { classId: row.class_id, name: row.class_name },
    access: { expiresAt: row.expires_at },
    coverage: {
      knownThroughSession: sessions.at(-1)?.sessionNumber || 0,
      schedule: row.planned_sessions ? 'teacher_confirmed' : 'not_connected',
      plannedSessions: row.planned_sessions ? Number(row.planned_sessions) : null,
      planOutdated: Boolean(row.planned_sessions && sessions.length > Number(row.planned_sessions)),
      testResults: 'not_connected'
    },
    summary: {
      totalSessions: sessions.length,
      submittedComplete: sessions.filter(item => item.completeness === 'complete').length,
      attendedSessions: sessions.filter(item => attendedStatuses.has(item.attendanceStatus)).length,
      availableReports: reports.length
    },
    latestReport: reports.at(-1) || null,
    sessions,
    reports
  };
}

export function createLearningService({ pool, erpScheduleReader = null, testSourceReader = null,
  testResultReader = null, portalTestReader = null, portalAssignmentReader = null, journeyCommentsEnabled = false, progressLinkCipher = null,
  portalFirstForClass=()=>false,portalWindowForClass=()=>false,refreshClassRoster=null,journeyJitOff = true, publicDefinitionCacheBytes = 16 * 1024 * 1024,
  checkpointAnalyticsClassIds = [], draftAnalyticsClassIds = [], logger = null,
  resultsForClass=()=>({}), publicWindowSnapshot = false, commentPortalSessionForClass = () => false }) {
  if (!pool) throw new Error('Learning service cần database pool riêng.');
  const results=createSpeakingResults({logger,readCalendar:(classId,database,includeUnassigned)=>
    readPortalCalendar(classId,undefined,{database,includeUnassigned})});
  const comments=journeyCommentsEnabled?createJourneyCommentService({
    pool,ErrorType:LearningError,cipher:progressLinkCipher,commentPortalSessionForClass,resultsForClass,results,logger,
    validatePortalSession:createPinnedCommentSessionValidator({ErrorType:LearningError,portalAssignmentReader,logger})
  }):null;
  const pendingPublicAssignments=new Map();
  const publicDefinitions=new Map();
  const pendingDefinitions=new Map();
  let publicDefinitionBytes=0;

  async function readPublishedDefinition(row,timing) {
    const key=row.form_version_id+':'+row.definition_hash;
    const saved=publicDefinitions.get(key);
    if(saved){
      publicDefinitions.delete(key);
      if(Date.now()<saved.expiresAt){
        publicDefinitions.set(key,saved);
        if(timing)timing.definitionCache='hit';
        return saved.definition;
      }
      publicDefinitionBytes-=saved.bytes;
    }
    if(pendingDefinitions.has(key)){
      if(timing)timing.definitionCache='coalesced';
      return pendingDefinitions.get(key);
    }
    if(timing)timing.definitionCache=publicDefinitionCacheBytes>0?'miss':'disabled';
    const pending=(async()=>{
      const result=await pool.query(fetchPublishedLearningDefinitionSql,[row.form_version_id,row.definition_hash]);
      const record=assertSingleRow(result,'ASSIGNMENT_NOT_AVAILABLE','Phiếu đã đổi hoặc không còn tồn tại.',404);
      const definition=parseFormDefinition(asObject(record.public_definition));
      const bytes=Buffer.byteLength(JSON.stringify(definition));
      if(bytes<=publicDefinitionCacheBytes){
        while(publicDefinitionBytes+bytes>publicDefinitionCacheBytes){
          const [oldest,entry]=publicDefinitions.entries().next().value;
          publicDefinitions.delete(oldest);
          publicDefinitionBytes-=entry.bytes;
        }
        publicDefinitions.set(key,{definition,bytes,expiresAt:Date.now()+30*60*1000});
        publicDefinitionBytes+=bytes;
      }
      return definition;
    })();
    pendingDefinitions.set(key,pending);
    try{return await pending;}finally{pendingDefinitions.delete(key);}
  }
  async function measureJourney(timing, step, read) {
    if (!timing) return read();
    const start=performance.now();
    try { return await read(); }
    finally { timing[step]=Math.round(performance.now()-start); }
  }

  async function readJourneyRows(values, timing) {
    if (!journeyJitOff) return measureJourney(timing,'sqlMs',()=>pool.query(fetchStudentCourseJourneySql,values));
    const client=await measureJourney(timing,'poolWaitMs',()=>pool.connect());
    let discard;
    try {
      await client.query('BEGIN READ ONLY');
      await client.query('SET LOCAL jit = off');
      // This SQL has its own prepared statement, separate from plans built with JIT enabled.
      const result=await measureJourney(timing,'sqlMs',()=>client.query(studentJourneyJitOffSql,values));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { discard=rollbackError; }
      throw error;
    } finally {
      client.release(discard);
    }
  }
  async function attachPortalTests(view,classId,studentRef=null){
    if(!portalTestReader)return view;
    try{const response=await portalTestReader({classId,studentRefs:studentRef?[studentRef]:view.students.map(s=>s.studentRef)});
      const byStudent=new Map();for(const row of response.results){const list=byStudent.get(row.studentRef)||[];list.push(row.result);byStudent.set(row.studentRef,list);}
      return studentRef?{...view,externalTests:[...(view.externalTests||[]),...(byStudent.get(studentRef)||[])],coverage:{...view.coverage,portalTests:response.coverage}}
        :{...view,portalTestCoverage:response.coverage,students:view.students.map(s=>({...s,externalTests:[...(s.externalTests||[]),...(byStudent.get(s.studentRef)||[])]}))};
    }catch{return studentRef?{...view,coverage:{...view.coverage,portalTests:'temporarily_unavailable'}}:{...view,portalTestCoverage:'temporarily_unavailable'};}
  }
  async function attachComments(view,classId,studentRef=null,reviewer=null) {
    if(!comments) return view;
    view={...view,journeyCommentsEnabled:true};
    const [notes,drafts]=await Promise.all([
      comments.readComments(classId,studentRef),
      !studentRef&&reviewer?.email&&view.portalSchedule
        ?pool.query(`SELECT student_ref::text,session_number FROM learning.teacher_session_comment_draft
            WHERE teacher_email=$1 AND erp_course_class_id=$2::bigint AND note_text IS NOT NULL`,
            [reviewer.email.trim().toLowerCase(),classId])
        :null
    ]);
    const ownDrafts=new Set((drafts?.rows||[]).map(row=>row.student_ref+':'+row.session_number));
    const commentStorageConflicts=new Set(view.commentStorageConflicts);
    delete view.commentStorageConflicts;
    const superseded=new Set(notes.map(note=>note.sessionNumber));
    const byKey=new Map(notes.filter(note=>(!studentRef||note.visibility==='visible')&&!commentStorageConflicts.has(note.sessionNumber))
      .map(note=>[note.studentRef+':'+note.sessionNumber,note]));
    if(view.sessions && studentRef) return {...view,sessions:view.sessions.map(session=>({...session,
      ...(superseded.has(session.sessionNumber)?{teacherSessionFeedback:null}:{}),
      sessionComment:byKey.get(studentRef+':'+session.sessionNumber)||null}))};
    return {...view,students:view.students.map(student=>({...student,
      ...(student.cells?{cells:student.cells.map(cell=>({...cell,
          ...(ownDrafts.has(student.studentRef+':'+cell.sessionNumber)?{hasOwnDraft:true}:{}),sessionComment:byKey.get(student.studentRef+':'+cell.sessionNumber)||null}))}
        :{sessionComment:byKey.get(student.studentRef+':'+view.sessionNumber)||null})}))};
  }

  async function readErpSchedule(classId, fresh = false, { allowEmpty = false, displayOnly = false, observe, observeError } = {}) {
    if (!erpScheduleReader) {
      throw new LearningError('ERP_SCHEDULE_NOT_CONFIGURED',
        'Nguồn lịch ERP chưa được cấu hình. Hãy giữ bản chốt và thử đọc lại sau.', 503);
    }
    try { return await erpScheduleReader(classId, { fresh, allowEmpty, displayOnly, observe }); }
    catch(error) {
      observeError?.(error);
      throw new LearningError('ERP_SCHEDULE_UNAVAILABLE',
        'Chưa đọc được lịch ERP; bản chốt vẫn được giữ. Hãy thử đọc lại.', 503);
    }
  }

  async function authorizeJourneyTarget(database, {assignmentId,classId,reviewer}) {
    const result=await database.query(classId?authorizeLearningJourneyPlanClassSql:authorizeLearningJourneyPlanAssignmentSql,
      [classId||assignmentId,reviewer.email,reviewer.canAccessAllClasses]);
    return assertSingleRow(result,classId?'CLASS_ACCESS_DENIED':'ASSIGNMENT_ACCESS_DENIED',
      classId?'Lớp không thuộc phạm vi được cấp quyền.':'Không tìm thấy phiếu trong phạm vi được cấp quyền.',classId?403:404);
  }

  async function resolvePortalWindow(database,assignmentId,classId,window,{
    forDisplay=false,fresh=false,portalWindowKnown=false,timing,displayRow
  }={}){
    if(!portalAssignmentReader||(!portalWindowKnown&&!await portalWindowForClass(classId,timing)))return window;
    const row=forDisplay&&displayRow?displayRow:(await measureJourney(timing,'portalBindingMs',()=>database.query(`SELECT a.session_number,p.session_dates,
      target.portal_session_id::text AS pinned_id,binding.target_session_id::text AS binding_id,binding.review_required
      FROM learning.form_assignment a
      LEFT JOIN learning.form_assignment_portal_target target ON target.assignment_id=a.id
      LEFT JOIN learning.portal_attendance_binding binding ON binding.assignment_id=a.id
      LEFT JOIN learning.class_journey_plan p ON p.erp_course_class_id=a.erp_course_class_id WHERE a.id=$1::uuid`,[assignmentId]))).rows[0];
    const portalId=row?.pinned_id||row?.binding_id||normalizeJourneySessionDates(row?.session_dates)
      .find(item=>item.sessionNumber===Number(row?.session_number))?.erpSessionId;
    if(!portalId){
      if(timing)timing.portalScheduleRoute='no_binding';
      return window;
    }
    if(timing)timing.portalScheduleRoute=forDisplay?'display':'admission';
    let schedule;
    try{
      const raw=await measureJourney(timing,'portalScheduleMs',()=>portalAssignmentReader(classId,{
        allowEmpty:true, fresh, displayOnly:forDisplay, allowStale:forDisplay&&!fresh,
        observe: timing ? (cache,age)=>{timing.portalScheduleCache=cache;timing.portalScheduleAgeMs=age;} : undefined
      }));
      schedule=assignmentPortalSchedule(classId,raw,{portalFirst:true});
    }catch{ /* A read failure keeps the last readable worksheet and blocks new admissions. */ }
    const conflict=row.review_required||row.pinned_id&&row.binding_id&&row.pinned_id!==row.binding_id;
    const value=applyPortalSubmissionWindow(window,conflict?{...schedule,sessions:[]}:schedule,portalId);
    try{logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'portal_submission_window',classId,
      portalSessionId:portalId,status:value.portalSession.status,scheduleCheckedAt:value.portalSession.checkedAt,
      effectiveOpensAt:value.effectiveOpensAt,reason:value.reason,forDisplay,serverOccurredAt:new Date().toISOString()}));}
    catch{ /* The response does not depend on diagnostic logging. */ }
    return value;
  }

  async function requireSubmissionWindow(database, assignmentId, timing) {
    const {classId,window:stored}=await readSubmissionWindow(database,assignmentId,{withClass:true});
    if(timing)timing.classId=classId;
    const window=stored.canSubmit?await resolvePortalWindow(database,assignmentId,classId,stored,{timing}):stored;
    if (!window.canSubmit) {
      if(window.reason==='schedule_unavailable')throw new LearningError('ERP_SCHEDULE_UNAVAILABLE',
        'Chưa xác minh được lịch Portal. Nội dung đã lưu vẫn còn; hãy thử lại.',503);
      if(window.reason==='schedule_needs_review')throw new LearningError('ERP_SESSION_REVIEW_REQUIRED',
        'Buổi Portal đã nghỉ hoặc chưa xác minh. Nội dung đã lưu vẫn còn.',409);
      throw new LearningError('ASSIGNMENT_CLOSED',
        window.reason === 'three_students_cutoff'
          ? 'Phiếu đã khóa nhận bài từ 22:00 ngày học viên thứ ba nộp đủ.'
          : 'Phiếu chưa mở hoặc đã hết thời gian nhận bài.', 409);
    }
    if(!window.portalSession)await guardAssignmentSchedule(database, assignmentId);
    return window;
  }

  // Phiếu có mốc ERP đã chốt: kiểm đúng ID/ngày, giữ đích khi nhận bài.
  // Lỗi mạng giữ bản chốt; xung đột lịch thật giữ nháp và yêu cầu GV đối chiếu.
  async function guardAssignmentSchedule(database, assignmentId, capture = false) {
    if (!erpScheduleReader && !portalAssignmentReader) return;
    const portalColumns=portalAssignmentReader?', t.portal_session_id::text,t.starts_at,t.attendance_fingerprint':'';
    const portalJoin=portalAssignmentReader?'LEFT JOIN learning.form_assignment_portal_target t ON t.assignment_id=a.id':'';
    const row = (await database.query(`SELECT a.erp_course_class_id::text AS class_id,
      a.session_number, p.session_dates, p.revision${portalColumns} FROM learning.form_assignment a
      LEFT JOIN learning.class_journey_plan p ON p.erp_course_class_id=a.erp_course_class_id
      ${portalJoin}
      WHERE a.id=$1::uuid`, [assignmentId])).rows[0];
    const pinned=row?.portal_session_id?row:null;
    const confirmed = pinned ? {erpSessionId:pinned.portal_session_id,date:pinned.starts_at.slice(0,10)} :
      normalizeJourneySessionDates(row?.session_dates).find(s => s.sessionNumber === Number(row?.session_number));
    if (!confirmed?.erpSessionId) return;
    let schedule;
    try {
      schedule = pinned ? assignmentPortalSchedule(row.class_id, await portalAssignmentReader(row.class_id,{allowEmpty:true}))
        : decorateSchedule(row.class_id, await readErpSchedule(row.class_id));
    }
    catch { if (!capture) return; }
    const target = schedule?.sessions.find(s => s.erpSessionId === confirmed.erpSessionId);
    if (schedule && (schedule.ambiguous || !target || ![0, 1].includes(target.statusCode))) throw new LearningError('ERP_SESSION_REVIEW_REQUIRED',
      'Buổi học đã hủy, thiếu hoặc chưa xác định rõ. Bản nhập vẫn được giữ; giảng viên cần đối chiếu lịch.', 409);
    const binding = (await database.query('SELECT * FROM learning.portal_attendance_binding WHERE assignment_id=$1::uuid', [assignmentId])).rows[0];
    if (binding && (String(binding.target_session_id) !== confirmed.erpSessionId || binding.review_required))
      throw new LearningError('ERP_SESSION_REVIEW_REQUIRED', 'Đích điểm danh cần đối chiếu. Bản nhập vẫn được giữ.', 409);
    if (capture) {
      // Portal và Metabase dùng cùng ảnh lịch chuẩn hóa; đích đã nhận bài không đổi theo thứ tự ngày.
      const fingerprint = pinned ? (schedule?.attendanceFingerprint || pinned.attendance_fingerprint)
        : schedule ? JSON.stringify([String(row.class_id), [...schedule.sessions]
        .sort((a,b)=>a.startsAt.localeCompare(b.startsAt))
        .map(s=>[s.erpSessionId,s.startsAt,s.endsAt,s.statusCode])])
        : `confirmed-plan:${row.revision}:${confirmed.erpSessionId}`;
      if(binding&&(binding.accepted_at||binding.write_started)&&binding.schedule_fingerprint!==fingerprint
        &&!canRefreshBoundSchedule(binding,{targetSessionId:confirmed.erpSessionId,scheduleFingerprint:fingerprint}))
        throw new LearningError('ERP_SESSION_REVIEW_REQUIRED','Chưa đối chiếu được lịch của đúng mã buổi. Bản nhập vẫn được giữ.',409);
      await database.query(`INSERT INTO learning.portal_attendance_binding
        (assignment_id,class_id,session_number,target_session_id,schedule_fingerprint,accepted_at)
        VALUES($1::uuid,$2::bigint,$3,$4::bigint,$5,clock_timestamp())
        ON CONFLICT(assignment_id) DO UPDATE SET
          schedule_fingerprint=CASE WHEN learning.portal_attendance_binding.target_session_id=EXCLUDED.target_session_id
            AND NOT learning.portal_attendance_binding.review_required THEN EXCLUDED.schedule_fingerprint
            ELSE learning.portal_attendance_binding.schedule_fingerprint END,
          accepted_at=COALESCE(learning.portal_attendance_binding.accepted_at,EXCLUDED.accepted_at)`,
      [assignmentId,row.class_id,Number(row.session_number),confirmed.erpSessionId,fingerprint]);
    }
  }

  async function readPortalSchedule(classId,timing) {
    return assignmentPortalSchedule(classId,await measureJourney(timing,'portalScheduleMs',()=>portalAssignmentReader(classId,{
      allowEmpty:true,displayOnly:true,allowStale:true,
      observe:timing?((value,age)=>{timing.portalScheduleCache=value;timing.portalScheduleAgeMs=age;}):undefined
    })),{portalFirst:true});
  }

  function historyTargets(booked,bindings,preview){
    const occupied=new Map(booked.map(row=>[Number(row.session_number),row.portal_session_id]));
    const saved=new Map(bindings.map(row=>[Number(row.session_number),row.portal_session_id]));
    return [
      ...booked.map(row=>saved.has(Number(row.session_number))&&saved.get(Number(row.session_number))!==row.portal_session_id
        ?{...row,comment_conflict:true}:row),
      ...bindings.filter(row=>!occupied.has(Number(row.session_number))).map(row=>({...row,comment_slot:'saved'})),
      ...preview.filter(row=>!occupied.has(Number(row.session_number))).map(row=>({...row,comment_slot:'preview'}))
    ];
  }

  async function readPortalCalendar(classId,timing,{includeUnassigned=false,database=pool}={}) {
    if(!await portalFirstForClass(classId))return null;
    try {
      const [schedule, plan, booked, bindings]=await Promise.all([readPortalSchedule(classId,timing),
        database.query(fetchLearningJourneyPlanSql,[classId]),database.query(occupiedPortalTargetsSql,[classId]),
        comments?readPortalCommentBindings(database,classId):[]]);
      const preview=includeUnassigned&&comments&&await commentPortalSessionForClass(classId)
        ?previewUnassignedCommentSessions(schedule,(await database.query(reservedPortalStorageNumbersSql,[classId])).rows,bindings)
        :[];
      const rows=historyTargets(booked.rows,bindings,preview);
      return portalCalendar(schedule,normalizeJourneySessionDates(plan.rows[0]?.session_dates),rows);
    }
    catch { throw new LearningError('ERP_SCHEDULE_UNAVAILABLE','Tạm thời chưa đọc được lịch Portal.',503); }
  }

  async function currentPublicWindow(assignment,verifyPortalSchedule,timing,displayRow){
    if(timing){
      timing.classId=assignment.class.id;
      timing.portalScheduleVerification=verifyPortalSchedule===true;
    }
    if(await measureJourney(timing,'classMetadataMs',()=>portalWindowForClass(assignment.class.id,timing))){
      return {...assignment,submissionWindow:await resolvePortalWindow(pool,assignment.assignmentId,
        assignment.class.id,assignment.submissionWindow,{
          forDisplay:true, fresh:verifyPortalSchedule, portalWindowKnown:true, timing, displayRow
        })};
    }
    return verifyPortalSchedule?verifyPortalOpen(assignment,timing):assignment;
  }

  async function verifyPortalOpen(assignment,timing) {
    if(!await measureJourney(timing,'portalFirstPolicyMs',()=>portalFirstForClass(assignment.class.id,timing)))return assignment;
    const [saved,plan]=await measureJourney(timing,'portalBindingMs',()=>Promise.all([
      pool.query(`SELECT coalesce(t.portal_session_id,b.target_session_id)::text AS portal_id
        FROM learning.form_assignment a
        LEFT JOIN learning.form_assignment_portal_target t ON t.assignment_id=a.id
        LEFT JOIN learning.portal_attendance_binding b ON b.assignment_id=a.id
        WHERE a.id=$1::uuid`,[assignment.assignmentId]),
      pool.query(fetchLearningJourneyPlanSql,[assignment.class.id])
    ]));
    const id=saved.rows[0]?.portal_id||normalizeJourneySessionDates(plan.rows[0]?.session_dates)
      .find(item=>item.sessionNumber===assignment.sessionNumber)?.erpSessionId;
    let current;
    try {
      const raw=await measureJourney(timing,'portalScheduleMs',()=>portalAssignmentReader(assignment.class.id,{
        fresh:true, allowEmpty:true,
        observe: timing ? (cache,age)=>{timing.portalScheduleCache=cache;timing.portalScheduleAgeMs=age;} : undefined
      }));
      current=assignmentPortalSchedule(assignment.class.id,raw).sessions.filter(item=>item.erpSessionId===id);
    } catch { throw new LearningError('ERP_SCHEDULE_UNAVAILABLE','Chưa kiểm được lịch Portal trước khi mở phiếu.',503); }
    const lesson=current.length===1?current[0]:null;
    const start=lesson?Date.parse(lesson.startsAt.replace(' ','T')+'+07:00'):NaN;
    if(!lesson||![0,1].includes(lesson.statusCode)||!Number.isFinite(start))
      throw new LearningError('ERP_SESSION_REVIEW_REQUIRED','Buổi Portal đã nghỉ hoặc chưa có lịch hợp lệ.',409);
    if(Date.now()>=start-300000)return assignment;
    return {...assignment,submissionWindow:{...assignment.submissionWindow,canSubmit:false,reason:'not_open'}};
  }

  async function attachCurrentSchedule(view, classId, timing) {
    if (await portalFirstForClass(classId)) {
      try {
        const [schedule, plan, booked, bindings]=await Promise.all([
          readPortalSchedule(classId,timing).catch(()=>({sessions:[],ambiguous:true,scheduleStale:true})),
          pool.query(fetchLearningJourneyPlanSql,[classId]),
          pool.query(occupiedPortalTargetsSql,[classId]),
          comments?readPortalCommentBindings(pool,classId):[]
        ]);
        const byNumber=new Map(booked.rows.map(row=>[Number(row.session_number),row.portal_session_id]));
        const commentStorageConflicts=bindings.filter(binding=>byNumber.has(Number(binding.session_number))
          && byNumber.get(Number(binding.session_number))!==binding.portal_session_id).map(row=>Number(row.session_number));
        const preview=view.students&&comments&&await commentPortalSessionForClass(classId)
          ?previewUnassignedCommentSessions(schedule,(await pool.query(reservedPortalStorageNumbersSql,[classId])).rows,bindings)
          :[];
        const rows=historyTargets(booked.rows,bindings,preview);
        const journey=includeStoredCommentSessions(view,[...bindings,...preview]);
        const projected=projectPortalJourney({...journey,commentStorageConflicts},schedule,
          normalizeJourneySessionDates(plan.rows[0]?.session_dates),rows,vietnamDate.format(new Date()),
          {applyWindow:await portalWindowForClass(classId)});
        try {
          const calendar=projected.portalSchedule;
          const linked=new Map(calendar.links.map(link=>[link.storageSessionNumber,link]));
          const grouped=new Map();
          for(const session of projected.sessions){
            const link=linked.get(session.sessionNumber);
            if(!link||link.historyConflict||link.reviewRequired||calendar.ambiguous||session.scheduleStatus!=='connected')continue;
            grouped.set(link.id,(grouped.get(link.id)||0)+1);
          }
          logger?.info?.(JSON.stringify({type:'progress_log_history',classId,role:view.students?'teacher':'student',
            rows:projected.sessions.length,sharedSlots:[...grouped.values()].filter(count=>count>1).length,
            conflicts:calendar.links.filter(link=>link.historyConflict||link.reviewRequired).length,
            status:projected.scheduleStatus,serverOccurredAt:new Date().toISOString()}));
        } catch { /* A diagnostic event must never block the class. */ }
        return projected;
      } catch { return {...view,scheduleStatus:'temporarily_unavailable',
        portalSchedule:{version:null,checkedAt:null,refreshInMs:30000,stale:true,entries:[]}}; }
    }
    let result=view;
    try {
      if(erpScheduleReader){
        const schedule = decorateSchedule(classId, await measureJourney(timing,'erpMs',()=>readErpSchedule(classId,false,{
          displayOnly:true,observe:timing?(value=>{timing.erpCache=value;}):undefined,
          observeError:timing?(error=>{
            const code=error?.message;
            timing.erpError=/^ERP_SCHEDULE_[A-Z_]{1,44}$/.test(code||'')?code:
              ['TimeoutError','AbortError'].includes(error?.name)?'ERP_SCHEDULE_TIMEOUT':'ERP_SCHEDULE_UNAVAILABLE';
          }):undefined
        })));
        const plan = await pool.query(fetchLearningJourneyPlanSql, [classId]);
        const baseline = await pool.query('SELECT erp_snapshot FROM learning.journey_plan_change WHERE class_id=$1::bigint ORDER BY id DESC LIMIT 1',[classId]);
        const bindings = await pool.query(`SELECT binding.* FROM learning.portal_attendance_binding AS binding
          JOIN learning.form_assignment AS assignment ON assignment.id = binding.assignment_id
          WHERE assignment.erp_course_class_id = $1::bigint AND (binding.write_started OR binding.accepted_at IS NOT NULL)`, [classId]);
        result=reconcileJourneySchedule(view, schedule, normalizeJourneySessionDates(plan.rows[0]?.session_dates), bindings.rows, baseline.rows[0]?.erp_snapshot);
      }
    } catch { result={ ...view, scheduleStatus: 'temporarily_unavailable' }; }
    if(!portalAssignmentReader)return result;
    const direct=await pool.query(`SELECT a.id::text,t.portal_session_id::text,t.starts_at FROM learning.form_assignment_portal_target t
      JOIN learning.form_assignment a ON a.id=t.assignment_id WHERE a.erp_course_class_id=$1::bigint
      AND a.status IN ('published','closed')`,[classId]);
    if(!direct.rowCount)return result;
    let portalSchedule;
    try{portalSchedule=assignmentPortalSchedule(classId,await measureJourney(timing,'portalScheduleMs',()=>portalAssignmentReader(classId,{
      allowEmpty:true,displayOnly:true,observe:timing?((value,age)=>{timing.portalScheduleCache=value;timing.portalScheduleAgeMs=age;}):undefined
    })));}
    catch{return {...result,scheduleStatus:'temporarily_unavailable'};}
    const starts=new Map(direct.rows.map(row=>[row.id,row]));
    const today=vietnamDate.format(new Date());
    return {...result,sessions:result.sessions.map(session=>{
      const assignmentId=session.assignmentId||(session.assignments?.length===1?session.assignments[0].assignmentId:null);
      const pinned=starts.get(assignmentId);
      if(!pinned)return session;
      const current=portalSchedule.sessions.find(row=>row.erpSessionId===pinned.portal_session_id);
      const connected=!portalSchedule.ambiguous&&current&&[0,1].includes(current.statusCode);
      const start=connected?current.startsAt:pinned.starts_at;
      return {...session,erpSessionId:pinned.portal_session_id,sessionDate:start.slice(0,10),sessionStartTime:start.slice(11),
        future:start.slice(0,10)>today,scheduleStatus:connected?'connected':'needs_review'};
    })};
  }

  return {
    ...(comments||{}),
    async getTeacherPortalCalendar({classId,reviewer},timing) {
      const target=await authorizeJourneyTarget(pool,{classId,reviewer});
      return {classId:target.class_id,portalSchedule:await readPortalCalendar(target.class_id,timing,{includeUnassigned:true})};
    },
    async getStudentPortalCalendar({accessToken,publicToken,studentRef},timing) {
      const access=assertSingleRow(await pool.query(fetchStudentPortalCalendarClassSql,
        [accessToken?sha256(accessToken):null,publicToken||null,studentRef||null]),
        'PROGRESS_LINK_INVALID','Không tìm thấy hành trình cho người học và lớp đã chọn.',404);
      return {classId:access.class_id,studentRef:access.student_ref,portalSchedule:await readPortalCalendar(access.class_id,timing)};
    },
    async warmPublicDefinitions(classIds) {
      if(!publicDefinitionCacheBytes||!classIds.length)return;
      // Giờ Portal chỉ dùng để chọn nội dung làm nóng khi phiếu không đặt giờ mở.
      const {rows}=await pool.query(`WITH warmup AS (SELECT clock_timestamp() AS checked_at)
        SELECT DISTINCT version.id::text AS form_version_id,version.definition_hash
        FROM learning.form_assignment assignment
        JOIN learning.form_version version ON version.id=assignment.form_version_id
        LEFT JOIN learning.form_assignment_portal_target target ON target.assignment_id=assignment.id
        CROSS JOIN warmup
        WHERE assignment.erp_course_class_id=ANY($1::bigint[]) AND assignment.status='published'
          AND version.status='published' AND (
            assignment.opens_at BETWEEN warmup.checked_at AND warmup.checked_at+interval '10 minutes'
            OR (assignment.opens_at IS NULL AND target.starts_at BETWEEN
              to_char(warmup.checked_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI:SS')
              AND to_char((warmup.checked_at+interval '10 minutes') AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI:SS'))
          )
        LIMIT 20`,[classIds]);
      let failed=0;
      for(let index=0;index<rows.length;index+=2){
        const results=await Promise.allSettled(rows.slice(index,index+2).map(row=>readPublishedDefinition(row)));
        failed+=results.filter(result=>result.status==='rejected').length;
      }
      return {candidates:rows.length,failed};
    },
    // Một snapshot đọc giữ cùng connection; không phải xếp hàng lại sau từng vùng dữ liệu.
    readUsing(database){
      const reader=createLearningService({pool:database,erpScheduleReader,testSourceReader,testResultReader,portalTestReader,
        journeyCommentsEnabled,progressLinkCipher,checkpointAnalyticsClassIds,draftAnalyticsClassIds,logger,
        portalAssignmentReader,portalFirstForClass,portalWindowForClass,commentPortalSessionForClass,resultsForClass});
      return {getTeacherDashboard:reader.getTeacherDashboard,getTeacherLiveDrafts:reader.getTeacherLiveDrafts,getQuestionAnalytics:reader.getQuestionAnalytics};
    },
    async getPublicAssignment(publicToken,timing,{verifyPortalSchedule=false,statusOnly=false,studentRef}={}) {
      // Only coalesce reads in flight. Re-evaluate the schedule and each person's membership independently.
      if(timing)timing.publicWindowRead=publicWindowSnapshot?'snapshot':'separate';
      let pending=pendingPublicAssignments.get(publicToken);
      if(!pending){
        pending=(async()=>{
          const sql=publicWindowSnapshot?fetchPublicLearningAssignmentSnapshotSql:fetchPublicLearningAssignmentSql;
          const result=await measureJourney(timing,'assignmentSqlMs',()=>pool.query(sql,[publicToken]));
          const row=assertSingleRow(result,'ASSIGNMENT_NOT_AVAILABLE',
            'Phiếu chưa được mở, đã đóng hoặc không còn tồn tại.');
          const assignment=publicAssignment(row);
          assignment.submissionWindow=publicWindowSnapshot?submissionWindowFromRow(row)
            :await measureJourney(timing,'windowMs',()=>readSubmissionWindow(pool,assignment.assignmentId));
          return {row,assignment};
        })();
        pendingPublicAssignments.set(publicToken,pending);
        const clear=()=>pendingPublicAssignments.delete(publicToken);
        pending.then(clear,clear);
      }else if(timing)timing.assignmentSqlCache='coalesced';
      const {row,assignment}=await pending;
      const definition=!statusOnly||studentRef
        ?await measureJourney(timing,'definitionMs',()=>readPublishedDefinition(row,timing)):null;
      const {roster,...base}=assignment;
      const output=statusOnly?{
        assignmentId:base.assignmentId,formVersionId:base.formVersionId,definitionHash:base.definitionHash,
        class:{id:base.class.id},sessionNumber:base.sessionNumber,rosterVersion:base.rosterVersion,
        submissionWindow:base.submissionWindow,blockReleases:base.blockReleases,
        ...(studentRef?{entryStudentRef:roster.some(row=>row.studentRef===studentRef)?studentRef:null,
          firstBlockId:definition.blocks[0]?.blockId}:{}),
      }:{...assignment,definition:structuredClone(definition)};
      return currentPublicWindow(output,verifyPortalSchedule,timing,publicWindowSnapshot?row:null);
    },
    async getSubmissionStatus({publicToken,studentRef,sessionNumber},timing){
      const row=assertSingleRow(await measureJourney(timing,'sqlMs',()=>pool.query(fetchLearningSubmissionStatusSql,
        [null,publicToken,studentRef,sessionNumber])),'PROGRESS_LINK_INVALID','Phiếu, học viên và buổi học không khớp.',404);
      return {classId:row.class_id,studentRef:row.student_ref,assignmentId:row.assignment_id,
        sessionNumber:Number(row.session_number),submitted:row.submitted,active:row.active};
    },

    async startAttempt({ publicToken, studentRef, clientIdempotencyKey, identityConfirmed, resumeOnly=false }, timing) {
      if (identityConfirmed !== true) {
        throw new LearningError('IDENTITY_NOT_CONFIRMED', 'Bạn cần xác nhận đúng tên trước khi bắt đầu.');
      }
      return withTransaction(pool, async client => {
        const assignmentId = await measureJourney(timing,'lockMs',()=>lockSubmissionAssignment(client, { publicToken }));
        if (assignmentId) await measureJourney(timing,'windowMs',()=>requireSubmissionWindow(client, assignmentId,timing));
        const studentResult = await client.query(fetchAssignmentStudentSql, [publicToken, studentRef]);
        const student = assertSingleRow(
          studentResult,
          'STUDENT_NOT_IN_ASSIGNMENT',
          'Không tìm thấy học viên trong đúng phiếu của lớp này.'
        );
        const attemptResult = resumeOnly ? await client.query(`SELECT id::text AS attempt_id,attempt_token::text,assignment_id::text,form_version_id::text,
          definition_hash,student_ref::text,draft,draft_revision,status FROM learning.attempt WHERE assignment_id=$1::uuid AND student_ref=$2::uuid AND status='active'`,[student.assignment_id,student.student_ref]) : await client.query(insertLearningAttemptSql, [
          student.assignment_id,
          student.form_version_id,
          student.definition_hash,
          student.student_ref,
          clientIdempotencyKey
        ]);
        const attempt = assertSingleRow(attemptResult, resumeOnly?'ATTEMPT_NOT_FOUND':'ATTEMPT_NOT_CREATED', 'Chưa có phiên đang làm.', resumeOnly?404:409);
        if(timing)timing.attemptTrace=sha256(String(attempt.attempt_id)).slice(0,16);
        if (attempt.student_ref !== student.student_ref || attempt.assignment_id !== student.assignment_id) {
          throw new LearningError('ATTEMPT_IDENTITY_MISMATCH', 'Phiên làm bài không khớp học viên.', 409);
        }
        const checkpointResult = await client.query(fetchLearningAttemptCheckpointsSql, [attempt.attempt_id]);
        const definition = studentFeedbackDefinition(student.public_definition, student.answer_release_override);
        const gradingKeyResult = checkpointResult.rowCount
          ? await client.query(fetchLearningFormGradingKeySql, [attempt.form_version_id])
          : null;
        const gradingKey = gradingKeyResult?.rows[0]
          ? parseFormGradingKey(asObject(gradingKeyResult.rows[0].private_definition))
          : null;
        return {
          attemptToken: attempt.attempt_token,
          assignmentId: attempt.assignment_id,
          formVersionId: attempt.form_version_id,
          definitionHash: attempt.definition_hash,
          draft: asObject(attempt.draft),
          draftRevision: Number(attempt.draft_revision),
          attendance: await readCheckpointAttendance(client, student.assignment_id, student.student_ref),
          checkpointSubmissions: checkpointResult.rows.map(row => ({
            checkpointSubmissionId: row.checkpoint_submission_id,
            blockId: row.block_id,
            checkpoint: Number(row.checkpoint),
            completeness: row.completeness,
            missingItemVersionIds: asArray(row.missing_item_version_ids),
            result: studentCheckpoint(
              definition, gradingKey,
              definition.blocks.find(block => block.blockId === row.block_id),
              row.response_payload, feedbackScope(student)
            ),
            submittedAt: row.submitted_at
          })),
          identity: {
            studentRef: student.student_ref,
            studentName: student.student_name,
            discriminator: student.display_discriminator || '',
            classId: student.class_id,
            className: student.class_name,
            sessionNumber: Number(student.session_number)
          }
        };
      },timing);
    },

    async saveDraft({ attemptToken, revision, definitionHash, responses: inputResponses, includeTelemetry = false, displayTimingClassIds = [] }, timing) {
      const responses = parseResponses(inputResponses);
      const responseHash = sha256(stableStringify(responses));
      return withTransaction(pool, async client => {
        const contextResult = await client.query(fetchLearningAttemptContextSql, [attemptToken]);
        const context = assertSingleRow(contextResult, 'ATTEMPT_NOT_FOUND', 'Không tìm thấy phiên đang làm.');
        if (timing) {
          timing.attemptTrace = sha256(String(context.attempt_id)).slice(0,16);
          timing.serverRevision = Number(context.draft_revision);
        }
        if (context.attempt_status !== 'active') {
          throw new LearningError('ATTEMPT_ALREADY_SUBMITTED', 'Phiếu này đã được nộp.', 409);
        }
        if (context.definition_hash !== definitionHash) {
          throw new LearningError('FORM_VERSION_MISMATCH', 'Form đã thay đổi; hãy tải lại đúng phiên bản.', 409);
        }
        const definition = parseFormDefinition(asObject(context.public_definition));
        evaluateCompleteness(definition, responses);
        const saved = await measureJourney(timing,'writeMs',()=>client.query(saveLearningDraftSql, [
          attemptToken,
          revision,
          json(responses),
          responseHash,
          definitionHash
        ]));
        if (saved.rowCount !== 1) {
          throw new LearningError('STALE_DRAFT', 'Một bản mới hơn đã được lưu; trang sẽ tải lại draft mới.', 409);
        }
        let analyticsRevision;
        if (includeTelemetry && displayTimingClassIds.includes(context.class_id) &&
            Number(context.draft_revision) !== Number(saved.rows[0].draft_revision)) {
          await client.query('SAVEPOINT draft_display_timing');
          try {
            // The trigger owns this assignment revision until commit. Match the same transaction.
            const {rows} = await client.query(`SELECT revision::text FROM learning.assignment_live_revision
              WHERE assignment_id=$1::uuid AND transaction_id=txid_current()`, [context.assignment_id]);
            analyticsRevision = rows[0]?.revision;
          } catch {
            await client.query('ROLLBACK TO SAVEPOINT draft_display_timing');
          }
        }
        return {
          revision: Number(saved.rows[0].draft_revision),
          hash: saved.rows[0].draft_hash,
          savedAt: saved.rows[0].draft_updated_at,
          ...(includeTelemetry ? { telemetry:{ assignmentId:context.assignment_id, attemptId:context.attempt_id,
            ...(analyticsRevision ? {analyticsRevision} : {}) } } : {})
        };
      },timing);
    },

    async submitCheckpoint({ attemptToken, checkpointSubmissionId, blockId, checkpoint, draftRevision,
      definitionHash, responses: inputResponses, idempotencyKey }, timing) {
      const responses = parseResponses(inputResponses);
      return withTransaction(pool, async client => {
        await measureJourney(timing,'lockMs',()=>lockSubmissionAssignment(client, { attemptToken }));
        const contextResult = await client.query(fetchLearningAttemptContextSql, [attemptToken]);
        const context = assertSingleRow(contextResult, 'ATTEMPT_NOT_FOUND', 'Không tìm thấy phiên đang làm.');
        if (timing) {
          timing.attemptTrace = sha256(String(context.attempt_id)).slice(0,16);
          timing.serverRevision = Number(context.draft_revision);
        }
        if (context.definition_hash !== definitionHash) {
          throw new LearningError('FORM_VERSION_MISMATCH', 'Form đã thay đổi; hãy tải lại đúng phiên bản.', 409);
        }
        const definition = studentFeedbackDefinition(context.public_definition, context.answer_release_override);
        const block = definition.blocks.find(item => item.blockId === blockId && item.checkpoint === checkpoint);
        if (!block) {
          throw new LearningError('CHECKPOINT_IDENTITY_MISMATCH', 'Phần nộp không thuộc đúng form.', 409);
        }
        const validIds = new Set(block.items.map(item => item.itemVersionId));
        const blockResponses = Object.fromEntries(Object.entries(responses).filter(([id]) => validIds.has(id)));
        const gradingKey = parseFormGradingKey(asObject(context.private_definition));
        const completeness = evaluateCompleteness({ ...definition, blocks: [block] }, blockResponses);
        const responseHash = sha256(stableStringify(blockResponses));
        const existingResult = await client.query(findLearningCheckpointSubmissionSql, [
          attemptToken, blockId, idempotencyKey
        ]);
        if (existingResult.rowCount) {
          const existing = existingResult.rows[0];
          if (existing.response_hash !== responseHash) {
            throw new LearningError('CHECKPOINT_IDEMPOTENCY_CONFLICT', 'Mã nộp phần đã được dùng cho nội dung khác.', 409);
          }
          return {
            checkpointSubmissionId: existing.checkpoint_submission_id,
            blockId: existing.block_id,
            checkpoint: Number(existing.checkpoint),
            completeness: existing.completeness,
            missingItemVersionIds: asArray(existing.missing_item_version_ids),
            result: studentCheckpoint(definition, gradingKey, block, existing.response_payload, feedbackScope(context)),
            submittedAt: existing.submitted_at,
            attendance: await readCheckpointAttendance(client, context.assignment_id, context.student_ref),
            replayed: true
          };
        }
        if (context.attempt_status !== 'active') {
          throw new LearningError('ATTEMPT_NOT_ACTIVE', 'Phiếu này không còn ở trạng thái đang làm.', 409);
        }
        if (Number(draftRevision) < Number(context.draft_revision)) {
          throw new LearningError('STALE_CHECKPOINT', 'Phần này cũ hơn draft đã lưu trên máy chủ.', 409);
        }
        const releaseResult = await client.query(fetchLearningBlockReleaseSql, [context.assignment_id, blockId]);
        const release = assertSingleRow(releaseResult, 'BLOCK_RELEASE_MISSING', 'Phần này chưa được giảng viên cấu hình.', 409);
        if (release.status !== 'open') {
          throw new LearningError('BLOCK_NOT_OPEN', 'Phần này chưa được giảng viên mở hoặc đã đóng.', 409);
        }
        const submissionWindow = await measureJourney(timing,'windowMs',()=>requireSubmissionWindow(client, context.assignment_id,timing));
        const submittedAt = submissionWindow.serverNow;
        if (!['DEMO-56', 'DEMO-67'].includes(context.course_code)) {
          await measureJourney(timing,'scheduleGuardMs',()=>guardAssignmentSchedule(client, context.assignment_id, !context.is_makeup));
        }
        const inserted = await measureJourney(timing,'writeMs',()=>client.query(insertLearningCheckpointSubmissionSql, [
          checkpointSubmissionId, context.attempt_id, context.assignment_id, context.form_version_id,
          context.student_ref, blockId, checkpoint, 1, json(blockResponses), responseHash,
          completeness.complete ? 'complete' : 'incomplete', json(completeness.missingItemVersionIds),
          `checkpoint:${checkpointSubmissionId}:v1`, idempotencyKey, submittedAt
        ]));
        const row = assertSingleRow(inserted, 'CHECKPOINT_NOT_SAVED', 'Không lưu được phần vừa hoàn thành.', 500);
        const attendance = context.is_makeup ? {status:null,portalSyncQueued:false,makeup:true} : await measureJourney(timing,'attendanceMs',()=>recordCheckpointAttendance(client, context, row.checkpoint_submission_id, submittedAt));
        if(timing&&logger?.info){
          // The trigger owns this assignment revision until COMMIT. Never pair a later write with this receipt.
          timing.boardTrace=sha256(String(context.assignment_id)).slice(0,16);
          await measureJourney(timing,'boardVersionMs',async()=>{
            await client.query('SAVEPOINT board_version');
            try{
              const result=await client.query(`SELECT revision::text AS board_revision FROM learning.assignment_live_revision
                WHERE assignment_id=$1::uuid AND transaction_id=txid_current()`,[context.assignment_id]);
              timing.boardRevision=result.rows[0]?.board_revision;
            }catch{
              await client.query('ROLLBACK TO SAVEPOINT board_version');
            }
          });
        }
        return {
          checkpointSubmissionId: row.checkpoint_submission_id,
          blockId,
          checkpoint,
          completeness: completeness.complete ? 'complete' : 'incomplete',
          missingItemVersionIds: completeness.missingItemVersionIds,
          result: studentCheckpoint(definition, gradingKey, block, blockResponses, feedbackScope(context)),
          submittedAt: row.submitted_at,
          attendance,
          replayed: false
        };
      },timing);
    },

    async submit({ attemptToken, submissionId, definitionHash, draftRevision, responses: inputResponses }, timing) {
      const responses = parseResponses(inputResponses);
      const responseHash = sha256(stableStringify(responses));
      return withTransaction(pool, async client => {
        await measureJourney(timing,'lockMs',()=>lockSubmissionAssignment(client, { attemptToken }));
        const contextResult = await client.query(fetchLearningAttemptContextSql, [attemptToken]);
        const context = assertSingleRow(contextResult, 'ATTEMPT_NOT_FOUND', 'Không tìm thấy phiên đang làm.');
        if (timing) {
          timing.attemptTrace = sha256(String(context.attempt_id)).slice(0,16);
          timing.serverRevision = Number(context.draft_revision);
        }
        if (context.student_ref === null || context.assignment_id === null) {
          throw new LearningError('ATTEMPT_IDENTITY_MISSING', 'Phiên làm bài thiếu identity.', 409);
        }
        if (context.attempt_status === 'submitted') {
          const existingResult = await client.query(findLearningSubmissionSql, [attemptToken]);
          const existing = assertSingleRow(existingResult, 'SUBMISSION_NOT_FOUND', 'Không đọc lại được bài đã nộp.', 409);
          if (existing.response_hash !== responseHash) {
            throw new LearningError('SUBMISSION_ALREADY_FINAL', 'Phiếu đã nộp với nội dung khác; cần giảng viên mở lại.', 409);
          }
          return {
            receipt: asObject(existing.receipt),
            result: buildStudentQuizResult(
              internalResultFromRow(existing),
              studentFeedbackDefinition(existing.public_definition, existing.answer_release_override), new Date(), feedbackScope(existing)
            ),
            submissionWindow: await readSubmissionWindow(client, context.assignment_id),
            replayed: true
          };
        }
        if (context.attempt_status !== 'active') {
          throw new LearningError('ATTEMPT_NOT_ACTIVE', 'Phiên làm bài không còn hoạt động.', 409);
        }
        if (context.definition_hash !== definitionHash) {
          throw new LearningError('FORM_VERSION_MISMATCH', 'Form đã thay đổi; không thể nộp sai version.', 409);
        }
        if (Number(draftRevision) < Number(context.draft_revision)) {
          throw new LearningError('STALE_SUBMISSION', 'Bản nộp cũ hơn draft đã lưu trên máy chủ.', 409);
        }
        const definition = studentFeedbackDefinition(context.public_definition, context.answer_release_override);
        const gradingKey = parseFormGradingKey(asObject(context.private_definition));
        const completeness = evaluateCompleteness(definition, responses);
        const quizResult = gradeLearningSubmission({ definition, gradingKey, responses });
        const admission = await measureJourney(timing,'windowMs',()=>requireSubmissionWindow(client, context.assignment_id,timing));
        if (context.course_code !== 'DEMO-56' && context.course_code !== 'DEMO-67')
          await measureJourney(timing,'scheduleGuardMs',()=>guardAssignmentSchedule(client, context.assignment_id, !context.is_makeup));
        const receivedAt = admission.serverNow;
        // Nộp cuối giữ quyết định đã có từ checkpoint/giảng viên, kể cả phiếu còn câu trống.
        const priorAttendance = context.attendance_status
          ? { status: context.attendance_status, decided_by_email: context.attendance_decided_by_email } : null;
        const attendanceChanged = !context.is_makeup && (!priorAttendance || (priorAttendance.status === "pending_teacher" && !priorAttendance.decided_by_email));
        const attendanceStatus = context.is_makeup ? "makeup_exempt" : attendanceChanged ? 'self_confirmed' : priorAttendance.status;
        const receipt = buildSubmissionReceipt({ submissionId, receivedAt, completeness, quizResult, attendanceStatus });
        const evidence = buildEvidenceEnvelope({
          evidenceId: crypto.randomUUID(),
          submissionId,
          sourceRevision: 1,
          occurredAt: receivedAt,
          ingestedAt: receivedAt,
          organizationKey: context.organization_key,
          courseCode: context.course_code,
          classId: context.class_id,
          sessionNumber: Number(context.session_number),
          studentRef: context.student_ref,
          formVersionId: context.form_version_id,
          assignmentId: context.assignment_id,
          responses,
          quizResult,
          definition
        });

        const itemById = new Map(definition.blocks.flatMap(block => block.items).map(item => [item.itemVersionId, item]));
        const responseItems = [];
        const gradingItems = [];
        for (const resultItem of quizResult.items) {
          const item = itemById.get(resultItem.itemVersionId);
          if (!item || resultItem.itemFamilyId !== item.itemFamilyId) {
            throw new LearningError('RESULT_ITEM_IDENTITY_MISMATCH', 'Kết quả chấm không khớp câu hỏi.', 500);
          }
          responseItems.push({
            item_version_id: resultItem.itemVersionId,
            item_family_id: resultItem.itemFamilyId,
            position: resultItem.position,
            interaction_type: item.interactionType,
            pedagogical_type_code: resultItem.pedagogicalTypeCode,
            skill_codes: resultItem.skillCodes,
            response_value: resultItem.rawAnswer,
            answer_state: resultItem.answerState
          });
          gradingItems.push({
            item_version_id: resultItem.itemVersionId,
            raw_answer: resultItem.rawAnswer,
            normalized_answer: resultItem.normalizedAnswer,
            expected_answer: resultItem.expectedAnswer ?? null,
            answer_state: resultItem.answerState,
            verdict: resultItem.verdict,
            score_earned: resultItem.scoreEarned,
            max_score: resultItem.maxScore
          });
        }

        const operationKey = `grade:${submissionId}:v${quizResult.graderVersion}`;
        const attendanceReason = 'Đã nộp phiếu; câu trống không cản trở điểm danh.';
        const portalAttendanceUnitKey = `portal-attendance:${context.assignment_id}:session:${context.session_number}`;
        const portalAttendanceOperationKey = `portal-attendance:${submissionId}:v1`;
        const portalAttendanceIdempotencyKey = `portal-attendance:${submissionId}:enqueue:v1`;
        const finalized = await measureJourney(timing,'writeMs',()=>client.query(finalizeLearningSubmissionSql, [
          submissionId,
          context.attempt_id,
          context.assignment_id,
          context.form_version_id,
          context.student_ref,
          json(responses),
          responseHash,
          receipt.completeness,
          receipt.gradingStatus,
          json(receipt),
          receivedAt,
          json(responseItems),
          quizResult.graderVersion,
          operationKey,
          `${operationKey}:write`,
          json(quizResult),
          json(gradingItems),
          attendanceStatus,
          attendanceReason,
          `attendance:${submissionId}:v1`,
          evidence.evidenceId,
          evidence.sourceSystem,
          evidence.sourceRecordId,
          evidence.sourceRevision,
          evidence.entityKey,
          evidence.unitKey,
          evidence.operationKey,
          evidence.idempotencyKey,
          evidence.context.organizationKey,
          evidence.context.courseCode,
          evidence.context.classId,
          evidence.context.sessionNumber,
          evidence.visibility,
          json(evidence.payload),
          evidence.contentHash,
          evidence.rendererVersion,
          evidence.markdown,
          `analyze:${submissionId}:v1`,
          `analyze:${submissionId}:enqueue:v1`,
          json({
            schemaVersion: 'LearningAnalysisJobV1',
            evidenceId: evidence.evidenceId,
            submissionId,
            studentRef: context.student_ref,
            assignmentId: context.assignment_id
          }),
          portalAttendanceUnitKey,
          portalAttendanceOperationKey,
          portalAttendanceIdempotencyKey,
          json({
            schemaVersion: 'LearningPortalAttendanceJobV1',
            submissionId,
            assignmentId: context.assignment_id,
            classId: context.class_id,
            studentId: context.student_id,
            studentRef: context.student_ref,
            sessionNumber: Number(context.session_number),
            attendanceStatus: 'PRESENT'
          })
        ]));
        const finalizedRow = assertSingleRow(finalized, 'SUBMISSION_NOT_SAVED', 'Không thể lưu bài nộp.', 500);
        if (!finalizedRow.attempt_completed) {
          throw new LearningError('ATTEMPT_FINALIZE_FAILED', 'Không thể chốt phiên làm bài.', 409);
        }
        const isDemoAssignment = ['DEMO-56', 'DEMO-67'].includes(context.course_code)
          && String(context.class_id) === '990000567';
        if (Number(finalizedRow.response_item_count) !== responseItems.length
          || Number(finalizedRow.grading_item_count) !== gradingItems.length
          || Boolean(finalizedRow.attendance_event_saved) !== attendanceChanged
          || !finalizedRow.evidence_saved
          || !finalizedRow.outbox_saved
          || Boolean(finalizedRow.attendance_outbox_saved) !== (attendanceChanged && attendanceStatus === 'self_confirmed' && !isDemoAssignment)) {
          throw new LearningError('SUBMISSION_WRITE_INCOMPLETE', 'Bài nộp chưa được ghi đủ dữ liệu liên quan.', 500);
        }
        await measureJourney(timing,'deadlineMs',()=>refreshSubmissionDeadline(client, context.assignment_id));
        return {
          receipt,
          submissionWindow: await readSubmissionWindow(client, context.assignment_id),
          result: buildStudentQuizResult(quizResult, definition, new Date(), feedbackScope(context)),
          replayed: false
        };
      },timing);
    },

    async getResult({ attemptToken }) {
      const result = await pool.query(findLearningSubmissionSql, [attemptToken]);
      const row = assertSingleRow(result, 'RESULT_NOT_READY', 'Chưa có bài nộp hoàn chỉnh.', 404);
      return {
        submissionWindow: await readSubmissionWindow(pool, row.assignment_id),
        receipt: asObject(row.receipt),
        result: buildStudentQuizResult(internalResultFromRow(row),
          studentFeedbackDefinition(row.public_definition, row.answer_release_override), new Date(), feedbackScope(row))
      };
    },

    async getLearningJourneyContext(publicToken) {
      const result = await pool.query(fetchLearningJourneyContextSql, [publicToken]);
      const row = assertSingleRow(result, 'PROGRESS_LINK_INVALID',
        'Link phiếu không còn mở được hành trình.', 404);
      return {
        assignmentId: row.assignment_id,
        class: { id: row.class_id, name: row.class_name },
        courseCode: row.course_code || null,
        sessionNumber: Number(row.session_number),
        title: row.title,
        roster: asArray(row.roster)
      };
    },

    async getStudentCourseJourney({ accessToken, publicToken, studentRef, includeSkills=false, versioned=false, knownSkills }, timing) {
      const result = await readJourneyRows([
        accessToken ? sha256(accessToken) : null, publicToken || null, studentRef || null
      ],timing);
      const row = assertSingleRow(
        result,
        'PROGRESS_LINK_INVALID',
        accessToken ? 'Link hành trình không hợp lệ, đã hết hạn hoặc đã được thay thế.'
          : 'Không tìm thấy hành trình cho người học và lớp đã chọn.',
        404
      );
      const journey = buildStudentCourseJourney(row);
      const skillsVersion=versioned?sha256(JSON.stringify([row.class_id,row.student_ref,row.skills_source])):undefined;
      if(includeSkills&&(!versioned||!knownSkills||knownSkills!==skillsVersion)){
        try{
          const forms=await pool.query(`SELECT a.id::text AS assignment_id,a.session_number,v.public_definition,s.id::text AS submission_id,s.response_payload
              FROM learning.form_assignment a JOIN learning.form_version v ON v.id=a.form_version_id
              JOIN learning.assignment_student_status st ON st.assignment_id=a.id AND st.student_ref=$2::uuid
              JOIN learning.submission s ON s.id=st.submission_id WHERE a.erp_course_class_id=$1::bigint AND a.status IN ('published','closed')`,[row.class_id,row.student_ref]);
            journey.skillForms=forms.rows.filter(form=>journey.sessions.some(s=>s.assignmentId===form.assignment_id&&s.sessionNumber===Number(form.session_number))).map(form=>({
              sessionNumber:Number(form.session_number),submissionId:form.submission_id,responses:asObject(form.response_payload),
              definition:{blocks:asObject(form.public_definition).blocks.map(block=>({...block,items:block.items.filter(item=>item.interactionType==='number_score'||item.skillCodes?.includes('speaking'))}))}
            }));
        }catch(error){
          if(!versioned)throw error;
          journey.skillStatus='temporarily_unavailable';
        }
      }
      const mapped = normalizeJourneyTestSources(row.test_sources);
      if (mapped.length||testResultReader?.readStudent) {
        if (!testResultReader) {
          journey.coverage.testResults = 'temporarily_unavailable';
        } else {
          try {
            const results = await measureJourney(timing,'testsMs',()=>testResultReader.readStudent
              ? testResultReader.readStudent({classId:row.class_id,studentRef:row.student_ref})
              : testResultReader({classId:row.class_id,studentRef:row.student_ref,testSlugs:mapped.map(item=>item.testSlug)}));
            journey.externalTests=results;
            const bySlug = new Map(results.map(item => [item.testSlug, item]));
            const byNumber = new Map(mapped.map(item => [item.sessionNumber, bySlug.get(item.testSlug)]));
            journey.sessions = journey.sessions.map(session => ({ ...session,
              ...(byNumber.get(session.sessionNumber)
                ? { testResult: byNumber.get(session.sessionNumber) } : {}) }));
            journey.coverage.testResults = 'connected';
          } catch {
            journey.coverage.testResults = 'temporarily_unavailable';
          }
        }
      }
      const scheduled=await measureJourney(timing,'scheduleMs',()=>attachCurrentSchedule(journey,row.class_id,timing));
      const withTests=await measureJourney(timing,'portalTestsMs',()=>attachPortalTests(scheduled,row.class_id,row.student_ref));
      if(timing) {
        timing.scheduleStatus=withTests.scheduleStatus||'not_reported';
        timing.testStatus=withTests.coverage.testResults;
        timing.portalTestStatus=withTests.coverage.portalTests||'not_connected';
      }
      let resultWithNotes;
      try{resultWithNotes=await measureJourney(timing,'commentsMs',()=>attachComments(withTests,row.class_id,row.student_ref));}
      catch(error){
        if(!versioned)throw error;
        resultWithNotes={...withTests,commentsStatus:'temporarily_unavailable'};
      }
      if(!versioned)return resultWithNotes;
      return addJourneyVersions(resultWithNotes,journey.skillStatus?null:skillsVersion);
    },

    // Link/tên được kiểm bằng cùng nguồn Journey; chỉ trả bài nộp của đúng lớp/người/buổi.
    // Không tạo attempt, đọc khóa chấm, gửi Portal hoặc thay chính sách mở phần.
    async getStudentCourseSessionDetail(input,timing) {
      const journey = await this.getStudentCourseJourney(input,timing);
      const session = journey.sessions.find(item => item.sessionNumber === input.sessionNumber);
      if (!session) throw new LearningError('JOURNEY_SESSION_NOT_FOUND', 'Không tìm thấy buổi học trong hành trình.', 404);
      const hasSubmission = ['complete','incomplete'].includes(session.completeness);
      if (!hasSubmission && session.hasSubmittedParts && session.assignmentId && !session.conflict) {
        const {rows}=await pool.query(submittedPartsForHistorySql,
          [session.assignmentId,journey.class.classId,journey.student.studentRef,input.sessionNumber]);
        if (!rows.length || new Set(rows.map(row=>row.attempt_id)).size!==1)
          throw new LearningError('JOURNEY_DETAIL_MISMATCH','Hãy tải lại hành trình để xem đúng lượt.',409);
        const definition=studentFeedbackDefinition(rows[0].public_definition,rows[0].answer_release_override);
        const byBlock=new Map(rows.map(row=>[row.block_id,row]));
        const blocks=definition.blocks.filter(block=>byBlock.has(block.blockId));
        if(blocks.length!==rows.length) throw new LearningError('JOURNEY_DETAIL_MISMATCH','Phần đã nộp chưa khớp phiếu.',409);
        const responses={}, parts=[];
        for(const block of blocks){
          const row=byBlock.get(block.blockId);
          for(const item of block.items) if(Object.hasOwn(row.response_payload,item.itemVersionId))
            responses[item.itemVersionId]=row.response_payload[item.itemVersionId];
          const grade=studentCheckpoint(definition,row.private_definition,block,row.response_payload,row.released?[block.blockId]:[]);
          parts.push(grade?.parts[0]||{blockId:block.blockId,status:'unscored',items:[],answerRelease:'hidden'});
        }
        return {classId:journey.class.classId,student:journey.student,sessionNumber:input.sessionNumber,
          sessionDate:session.sessionDate,assignmentId:session.assignmentId,status:'partial',definition:{...definition,blocks},
          responses,parts,gradingItems:parts.flatMap(p=>p.items),sessionComment:session.sessionComment||null,
          testResult:session.testResult||null,attendanceStatus:session.attendanceStatus,portalSync:session.portalSync};
      }
      if (!hasSubmission && (session.sessionComment || session.testResult)) return {
        classId:journey.class.classId,student:journey.student,sessionNumber:input.sessionNumber,
        sessionDate:session.sessionDate,status:session.assignmentId?'not_submitted':'no_assignment',
        definition:null,responses:{},gradingItems:[],sessionComment:session.sessionComment,
        testResult:session.testResult||null};
      if (!hasSubmission) throw new LearningError('JOURNEY_SUBMISSION_NOT_READY',
        'Buổi này chưa có bài nộp cuối; hãy mở Progress Log theo lịch học.', 409);
      const result = await measureJourney(timing,'detailMs',()=>pool.query(fetchCourseSessionDetailSql,
        [journey.class.classId, input.sessionNumber, journey.student.studentRef]));
      if (result.rowCount > 1) throw new LearningError('JOURNEY_SESSION_CONFLICT',
        'Buổi có nhiều phiếu; giảng viên cần đối chiếu trước khi mở bài.', 409);
      const row = assertSingleRow(result, 'JOURNEY_SUBMISSION_NOT_READY', 'Chưa đọc được bài đã nộp.', 404);
      if (row.assignment_id !== session.assignmentId || row.student_ref !== journey.student.studentRef
        || !row.submission_id) throw new LearningError('JOURNEY_DETAIL_MISMATCH',
        'Dữ liệu buổi học đã thay đổi; hãy tải lại hành trình.', 409);
      const definition = studentFeedbackDefinition(row.public_definition, row.answer_release_override);
      const feedback = row.part_scores ? buildStudentQuizResult(asObject(row.student_result), definition, new Date(), feedbackScope(row)) : {items:asArray(row.grading_items)};
      return {classId:journey.class.classId, student:journey.student, sessionNumber:input.sessionNumber,
        sessionDate:session.sessionDate, status:session.completeness, definition:parseFormDefinition(asObject(row.public_definition)),
        submissionId:row.submission_id, responses:asObject(row.responses), gradingItems:feedback.items, parts:feedback.parts, assignmentId:row.assignment_id,
        teacherSessionFeedback:session.teacherSessionFeedback || null,sessionComment:session.sessionComment||null,
        attendanceStatus:session.attendanceStatus, portalSync:session.portalSync};
    },

    async listTeacherOptions({ email, canAccessAllClasses, readClassIds=[] }) {
      const result = await pool.query(listLearningTeacherOptionsSql, [email, canAccessAllClasses, readClassIds]);
      const options = asObject(result.rows[0]?.response || { classes: [], assignments: [] });
      const sources=await readPortalRosterSources(pool,options.classes.map(row=>row.class_id));
      const classes=await Promise.all(options.classes.map(async row=>{
        if(!sources.has(String(row.class_id)))return row;
        const roster=await readCourseCurrentRoster(pool,row.class_id,sources);
        return {...row,student_count:roster.rows.some(student=>!student.membership_verified)?null:roster.rowCount};
      }));
      return {...options,classes};
    },

    async listQuestionLibrary() {
      const result = await pool.query(listLearningQuestionLibrarySql);
      return result.rows.map(row => ({
        id: row.id,
        code: row.code,
        title: row.title,
        prompt: row.prompt,
        interactionType: row.interaction_type,
        pedagogicalTypeCode: row.pedagogical_type_code,
        layoutType: row.layout_type,
        graderType: row.grader_type,
        skillCodes: asArray(row.skill_codes),
        sharingScope: row.sharing_scope,
        approvedBy: row.approved_by_email || null,
        defaultConfig: asObject(row.default_config)
      }));
    },

    async publishReflectionForm({ reviewer, title, courseCode, classId, sessionNumber, opensAt, closesAt, items }) {
      return withTransaction(pool, async client => {
        const classResult = await client.query(authorizeLearningClassSql, [
          reviewer.email,
          reviewer.canAccessAllClasses,
          classId
        ]);
        const targetClass = assertSingleRow(classResult, 'CLASS_ACCESS_DENIED', 'Bạn không có quyền tạo phiếu cho lớp này.', 403);
        const requestedIds = items.map(item => item.libraryItemId);
        if (new Set(requestedIds).size !== requestedIds.length) {
          throw new LearningError('DUPLICATE_LIBRARY_ITEM', 'Một câu hỏi thư viện không được chọn hai lần.');
        }
        const libraryResult = await client.query(fetchLearningLibraryItemsSql, [requestedIds]);
        if (libraryResult.rowCount !== requestedIds.length) {
          throw new LearningError('LIBRARY_ITEM_MISMATCH', 'Có câu hỏi thư viện không còn hợp lệ.', 409);
        }
        const portalTarget=await portalWindowForClass(classId)?await legacyPortalDelivery(client,portalAssignmentReader,
          classId,sessionNumber,(code,message,status)=>new LearningError(code,message,status)):null;
        await refreshClassRoster?.(classId,{fresh:true});
        const sources=await readPortalRosterSources(client,[classId]);
        if(sources.get(String(classId))==='intraday')await lockPortalRosterClass(client,classId);
        const portalRoster=sources.get(String(classId));
        const rosterResult=portalRoster?await readCourseCurrentRoster(client,classId,sources)
          :await client.query(fetchLearningRosterForClassSql,[classId]);
        if(portalRoster&&!rosterIsVerified(rosterResult)){
          throw new LearningError('DRAFT_ROSTER_UNVERIFIED', 'Danh sách học viên cần được đối chiếu lại.', 409);
        }
        if (!rosterResult.rowCount) {
          throw new LearningError('CLASS_ROSTER_EMPTY', 'Lớp chưa có học viên hợp lệ để chốt roster.', 409);
        }

        const formVersionId = crypto.randomUUID();
        const itemInputs = new Map(items.map(item => [item.libraryItemId, item]));
        const blocks = [...new Set(items.map(item => item.checkpoint))].sort((a, b) => a - b).map(checkpoint => {
          const blockItems = libraryResult.rows
            .filter(row => itemInputs.get(row.id)?.checkpoint === checkpoint)
            .map((row, index) => {
              const input = itemInputs.get(row.id);
              const defaultConfig = asObject(row.default_config);
              return {
                itemFamilyId: row.id,
                itemVersionId: crypto.randomUUID(),
                position: Number(row.ordinality),
                prompt: row.prompt,
                helpText: '',
                interactionType: row.interaction_type,
                pedagogicalTypeCode: row.pedagogical_type_code,
                layoutType: row.layout_type,
                graderType: row.grader_type,
                groupId: null,
                required: input.required,
                maxScore: 0,
                options: asArray(defaultConfig.options),
                interactionConfig: defaultConfig.interactionConfig || {},
                skillCodes: asArray(row.skill_codes),
                evidenceSource: defaultConfig.evidenceSource || 'student_self_report',
                releasePolicy: 'inherit'
              };
            });
          return {
            blockId: crypto.randomUUID(),
            checkpoint,
            title: `Ghi nhanh ${checkpoint}`,
            instructions: 'Điền ngắn gọn ngay khi giảng viên yêu cầu.',
            items: blockItems
          };
        });
        const definition = parseFormDefinition({
          schemaVersion: 'FormDefinitionV1',
          formVersionId,
          title,
          kind: 'reflection',
          answerReleasePolicy: 'hidden',
          blocks
        });
        const gradingKey = parseFormGradingKey({
          schemaVersion: 'FormGradingKeyV1',
          formVersionId,
          graderVersion: 1,
          items: {},
          groups: {}
        });
        const definitionHash = sha256(stableStringify(definition));
        const gradingHash = sha256(stableStringify(gradingKey));
        const templateResult = await client.query(insertLearningFormTemplateSql, [title, reviewer.email]);
        const template = assertSingleRow(templateResult, 'FORM_TEMPLATE_NOT_CREATED', 'Không tạo được mẫu phiếu.', 500);
        await client.query(insertLearningFormVersionSql, [
          formVersionId,
          template.template_id,
          json(definition),
          definitionHash,
          reviewer.email
        ]);
        await client.query(insertLearningFormGradingKeySql, [
          formVersionId,
          json(gradingKey),
          gradingHash
        ]);
        const assignmentResult = await client.query(insertLearningAssignmentSql, [
          formVersionId,
          courseCode || null,
          classId,
          targetClass.class_name,
          sessionNumber,
          title,
          opensAt || null,
          closesAt || null,
          reviewer.email
        ]);
        const assignment = assertSingleRow(assignmentResult, 'ASSIGNMENT_NOT_CREATED', 'Không gán được phiếu cho lớp.', 500);
        await pinLegacyPortalDelivery(client,assignment.assignment_id,portalTarget);
        for (const roster of rosterResult.rows) {
          await client.query(insertLearningAssignmentRosterSql, [
            assignment.assignment_id,
            roster.student_ref,
            roster.student_id,
            roster.student_name,
            roster.display_discriminator
          ]);
        }
        for (const block of definition.blocks) {
          await client.query(insertLearningAssignmentBlockReleaseSql, [
            assignment.assignment_id,
            block.blockId,
            block.checkpoint,
            block.checkpoint === 1 ? 'open' : 'locked',
            reviewer.email
          ]);
        }
        return {
          assignmentId: assignment.assignment_id,
          publicToken: assignment.public_token,
          formVersionId,
          definitionHash,
          rosterCount: rosterResult.rowCount
        };
      }).catch(legacyPublishConflict);
    },

    async publishQuizForm({ reviewer, title, courseCode, classId, sessionNumber, opensAt, closesAt, definition: rawDefinition, gradingKey: rawGradingKey }) {
      const { definition, gradingKey } = parseQuizPublishInput({ title, definition: rawDefinition, gradingKey: rawGradingKey });
      const definitionHash = sha256(stableStringify(definition));
      const gradingHash = sha256(stableStringify(gradingKey));
      return withTransaction(pool, async client => {
        const classResult = await client.query(authorizeLearningClassSql, [
          reviewer.email,
          reviewer.canAccessAllClasses,
          classId
        ]);
        const targetClass = assertSingleRow(classResult, 'CLASS_ACCESS_DENIED', 'Bạn không có quyền tạo phiếu cho lớp này.', 403);
        const portalTarget=await portalWindowForClass(classId)?await legacyPortalDelivery(client,portalAssignmentReader,
          classId,sessionNumber,(code,message,status)=>new LearningError(code,message,status)):null;
        await refreshClassRoster?.(classId,{fresh:true});
        const sources=await readPortalRosterSources(client,[classId]);
        if(sources.get(String(classId))==='intraday')await lockPortalRosterClass(client,classId);
        const portalRoster=sources.get(String(classId));
        const rosterResult=portalRoster?await readCourseCurrentRoster(client,classId,sources)
          :await client.query(fetchLearningRosterForClassSql,[classId]);
        if(portalRoster&&!rosterIsVerified(rosterResult)){
          throw new LearningError('DRAFT_ROSTER_UNVERIFIED', 'Danh sách học viên cần được đối chiếu lại.', 409);
        }
        if (!rosterResult.rowCount) {
          throw new LearningError('CLASS_ROSTER_EMPTY', 'Lớp chưa có học viên hợp lệ để chốt roster.', 409);
        }

        const templateResult = await client.query(insertLearningQuizFormTemplateSql, [title, reviewer.email]);
        const template = assertSingleRow(templateResult, 'FORM_TEMPLATE_NOT_CREATED', 'Không tạo được mẫu phiếu.', 500);
        await client.query(insertLearningFormVersionSql, [
          definition.formVersionId,
          template.template_id,
          json(definition),
          definitionHash,
          reviewer.email
        ]);
        await client.query(insertLearningFormGradingKeySql, [
          definition.formVersionId,
          json(gradingKey),
          gradingHash
        ]);
        const assignmentResult = await client.query(insertLearningAssignmentSql, [
          definition.formVersionId,
          courseCode || null,
          classId,
          targetClass.class_name,
          sessionNumber,
          title,
          opensAt || null,
          closesAt || null,
          reviewer.email
        ]);
        const assignment = assertSingleRow(assignmentResult, 'ASSIGNMENT_NOT_CREATED', 'Không gán được quiz cho lớp.', 500);
        await pinLegacyPortalDelivery(client,assignment.assignment_id,portalTarget);
        for (const roster of rosterResult.rows) {
          await client.query(insertLearningAssignmentRosterSql, [
            assignment.assignment_id,
            roster.student_ref,
            roster.student_id,
            roster.student_name,
            roster.display_discriminator
          ]);
        }
        for (const block of definition.blocks) {
          await client.query(insertLearningAssignmentBlockReleaseSql, [
            assignment.assignment_id,
            block.blockId,
            block.checkpoint,
            block.checkpoint === 1 ? 'open' : 'locked',
            reviewer.email
          ]);
        }
        return {
          assignmentId: assignment.assignment_id,
          publicToken: assignment.public_token,
          formVersionId: definition.formVersionId,
          definitionHash,
          rosterCount: rosterResult.rowCount
        };
      }).catch(legacyPublishConflict);
    },

    async getTeacherAssignmentSessions({ classId, source, reviewer, assertAssignable, refresh }) {
      const target = await authorizeJourneyTarget(pool, { classId, reviewer });
      const sources=deliveryRosterSource(classId,await assertAssignable?.(target.class_id));
      let rosterUnavailable=false,problem;
      try{await refreshClassRoster?.(classId,{fresh:refresh==="1",deliveryLive:Boolean(sources)});}
      catch(error){
        rosterUnavailable=true;problem=rosterProblem(error.code||error.message);
        logger?.warn?.(JSON.stringify({type:"progress_log_operation",operation:"assignment_roster_check",classId,status:problem,serverOccurredAt:new Date().toISOString()}));
      }
      const portalFirst=await portalFirstForClass(classId);
      if(source==='portal'||portalFirst){
        const [roster,booked,schedule]=await Promise.all([
          readCourseCurrentRoster(pool,classId,sources),
          pool.query(occupiedPortalTargetsSql,[classId]),
          portalAssignmentReader?.(classId,{allowEmpty:true,displayOnly:true,allowStale:true,fresh:refresh==="1"})
            .then(raw=>assignmentPortalSchedule(classId,raw,{portalFirst})).catch(()=>null)
        ]);
        const today=vietnamDate.format(new Date());
        const makeupAllowed=Boolean(sources&&deliveryStage().makeup);
        const sessions=schedule?portalAssignmentTargets(schedule)
          .filter(row=>(row.date>=today||makeupAllowed&&makeupWindow(row.startsAt,Date.now()))&&!isPortalAssignmentOccupied(booked.rows,row,portalFirst))
          .map(row=>({sessionNumber:row.erpSessionNumber,date:row.date,...(row.date<today?{makeup:true}:{}),kind:'lesson',status:'available',
            portalTarget:{id:row.erpSessionId,startsAt:row.startsAt}})):[];
        return {classId:target.class_id,rosterStatus:rosterUnavailable||!rosterIsVerified(roster)?'unverified':!roster.rowCount?'empty':'verified',
          ...(roster.intraday?{rosterRevision:roster.rosterRevision,rosterCheckedAt:roster.rosterCheckedAt,rosterCount:roster.rowCount}:{}),
          ...(roster.portalSource?{rosterSourceStatus:rosterUnavailable?problem:roster.portalSource}:{}),scheduleStatus:!schedule||schedule.scheduleStale?'unavailable':schedule.ambiguous?'needs_review':schedule.sessions.length?'ready':'empty',
          scheduleVersion:schedule?.fingerprint,scheduleCheckedAt:schedule?.scheduleCheckedAt,
          scheduleRefreshInMs:schedule?.scheduleRefreshInMs,scheduleStale:schedule?.scheduleStale===true,sessions,proposals:[]};
      }
      const [planResult, roster, baselineResult] = await Promise.all([
        pool.query(fetchLearningJourneyPlanSql, [classId]),
        readCourseCurrentRoster(pool,classId,sources),
        pool.query('SELECT erp_snapshot FROM learning.journey_plan_change WHERE class_id=$1::bigint ORDER BY id DESC LIMIT 1', [classId])
      ]);
      const plan = planResult.rows[0];
      const baseline = baselineResult.rows[0]?.erp_snapshot;
      let confirmed = normalizeJourneySessionDates(plan?.session_dates);
      const booked = new Set(asArray(target.assignment_session_numbers).map(Number));
      const tests = new Set(asArray(plan?.test_session_numbers).map(Number));
      const rosterStatus=rosterUnavailable||!rosterIsVerified(roster)?'unverified':!roster.rowCount?'empty':'verified';
      let schedule;
      try {
        schedule = decorateSchedule(classId, await readErpSchedule(classId, false, { allowEmpty: true }), confirmed);
      } catch (error) {
        if (!['ERP_SCHEDULE_UNAVAILABLE', 'ERP_SCHEDULE_NOT_CONFIGURED'].includes(error.code)) throw error;
      }
      confirmed=currentConfirmedDates(confirmed,schedule);
      const byNumber = new Map(confirmed.map(slot => [slot.sessionNumber, slot]));
      const numbers = new Set(booked);
      for (let number = 1; number <= Number(plan?.total_sessions || 0); number++) numbers.add(number);
      const sessions = [...numbers].sort((a, b) => a - b).map(sessionNumber => {
        const slot = byNumber.get(sessionNumber);
        let status = 'needs_confirmation';
        if (booked.has(sessionNumber)) status = 'occupied';
        else if (slot?.erpSessionId) {
          status = !schedule ? 'unavailable' : matchesConfirmedScheduleSlot(slot, schedule, baseline) ? 'available' : 'needs_review';
        }
        return { sessionNumber, date: slot?.date || null, kind: tests.has(sessionNumber) ? 'test' : 'lesson', status };
      });
      const assignedErp = new Set(confirmed.map(slot => slot.erpSessionId).filter(Boolean));
      const proposals = (schedule?.sessions || []).filter(row => row.proposalEligible && !assignedErp.has(row.erpSessionId))
        .map(row => ({ sessionNumber: row.erpSessionNumber, date: row.date, startsAt: row.startsAt }));
      const scheduleStatus = !schedule ? 'unavailable' : schedule.ambiguous ? 'needs_review'
        : !schedule.sessions.some(row => row.proposalEligible) ? 'empty'
          : !confirmed.some(slot => slot.erpSessionId) ? 'unconfirmed' : 'ready';
      return { classId: target.class_id, rosterStatus, scheduleStatus, sessions, proposals };
    },

    async getTeacherErpSchedule({ assignmentId, classId, reviewer }) {
      const target = await authorizeJourneyTarget(pool, {assignmentId,classId,reviewer});
      const schedule = await readErpSchedule(target.class_id, true);
      const current = await pool.query(fetchLearningJourneyPlanSql, [target.class_id]);
      const baseline=(await pool.query('SELECT erp_snapshot FROM learning.journey_plan_change WHERE class_id=$1::bigint ORDER BY id DESC LIMIT 1',[target.class_id])).rows[0]?.erp_snapshot;
      const usage = await pool.query(`SELECT DISTINCT a.session_number FROM learning.form_assignment a
        WHERE a.erp_course_class_id=$1::bigint AND (EXISTS(SELECT 1 FROM learning.attempt t WHERE t.assignment_id=a.id)
        OR EXISTS(SELECT 1 FROM learning.portal_attendance_binding b WHERE b.assignment_id=a.id AND (b.write_started OR b.accepted_at IS NOT NULL)))`, [target.class_id]);
      const decorated=decorateSchedule(target.class_id,schedule,normalizeJourneySessionDates(current.rows[0]?.session_dates));
      return { classId: target.class_id, className: target.class_name,
        scheduleChanges:reconcileJourneySchedule({sessions:normalizeJourneySessionDates(current.rows[0]?.session_dates).map(s=>({...s,sessionDate:s.date}))},decorated,
          normalizeJourneySessionDates(current.rows[0]?.session_dates),[],baseline).scheduleChanges,
        usedSessionNumbers: usage.rows.map(s=>Number(s.session_number)),
        assignmentSessionNumbers: asArray(target.assignment_session_numbers).map(Number),
        ...decorated };
    },

    async getTeacherTestSources({ assignmentId, classId, reviewer }) {
      const target = await authorizeJourneyTarget(pool, {assignmentId,classId,reviewer});
      if (!testSourceReader) {
        throw new LearningError('TEST_SOURCE_NOT_CONFIGURED',
          'Nguồn kết quả Test chưa được kết nối.', 503);
      }
      try {
        const tests = await testSourceReader(target.class_id);
        return { classId: target.class_id, className: target.class_name, tests };
      } catch {
        throw new LearningError('TEST_SOURCE_UNAVAILABLE',
          'Chưa đọc được nguồn kết quả Test; hãy thử lại sau.', 503);
      }
    },

    async getTeacherJourneyPlan({ assignmentId, classId, reviewer }) {
      const target = await authorizeJourneyTarget(pool, {assignmentId,classId,reviewer});
      const result = await pool.query(fetchLearningJourneyPlanSql, [target.class_id]);
      const plan = result.rows[0];
      const portalManaged=await portalFirstForClass(target.class_id);
      let dates=plan?normalizeJourneySessionDates(plan.session_dates):[];
      if(erpScheduleReader&&!portalManaged)try{dates=currentConfirmedDates(dates,decorateSchedule(target.class_id,await readErpSchedule(target.class_id)));}catch{/* Keep the confirmed ID/date while the source is unavailable. */}
      return {
        classId: target.class_id,
        className: target.class_name,
        ...(portalManaged?{portalManaged:true}:{}),
        highestKnownSession: Number(target.highest_known_session || 0),
        totalSessions: plan ? Number(plan.total_sessions) : null,
        testSessionNumbers: plan ? asArray(plan.test_session_numbers).map(Number) : [],
        testSources: plan ? normalizeJourneyTestSources(plan.test_sources) : [],
        sessionDates: dates,
        revision: plan ? Number(plan.revision) : 0,
        confirmedBy: plan?.confirmed_by_email || null,
        confirmedAt: plan?.confirmed_at || null
      };
    },

    async saveTeacherJourneyPlan({ assignmentId, classId, totalSessions, testSessionNumbers,
      testSources, sessionDates, expectedRevision, expectedScheduleFingerprint, operationId, reviewer }) {
      const requestHash = sha256(stableStringify({ totalSessions, testSessionNumbers, testSources,
        sessionDates, expectedRevision, expectedScheduleFingerprint }));
      const operationTarget = operationId ? await authorizeJourneyTarget(pool, {assignmentId,classId,reviewer}) : null;
      if (operationId) {
        const previous = (await pool.query('SELECT request_hash,next_plan FROM learning.journey_plan_change WHERE class_id=$1::bigint AND operation_id=$2::uuid',
          [operationTarget.class_id,operationId])).rows[0];
        if (previous) {
          if (previous.request_hash !== requestHash) throw new LearningError('JOURNEY_OPERATION_CONFLICT','Mã xác nhận đã dùng cho một bản chỉnh khác.',409);
          return {...previous.next_plan,replayed:true};
        }
      }
      let validatedSchedule = null;
      if (expectedScheduleFingerprint) {
        const target = await authorizeJourneyTarget(pool, {assignmentId,classId,reviewer});
        const schedule = decorateSchedule(target.class_id, await readErpSchedule(target.class_id, true));
        validatedSchedule = schedule;
        if (schedule.fingerprint !== expectedScheduleFingerprint) {
          throw new LearningError('ERP_SCHEDULE_STALE',
            'Lịch ERP đã đổi sau lần đọc. Hãy đọc lại lịch để đối chiếu; bản chỉnh chưa bị xóa.', 409);
        }
      }
      const newMappings = (sessionDates || []).filter(item => item.erpSessionId);
      if (newMappings.length) {
        const target = await authorizeJourneyTarget(pool, {assignmentId,classId,reviewer});
        const current = await pool.query(fetchLearningJourneyPlanSql, [target.class_id]);
        const previousByNumber = new Map(normalizeJourneySessionDates(current.rows[0]?.session_dates)
          .map(item => [item.sessionNumber, item]));
        const changed = newMappings.filter(item => {
          const prior = previousByNumber.get(item.sessionNumber);
          return prior?.erpSessionId !== item.erpSessionId || prior?.date !== item.date;
        });
        if (changed.length) {
          const schedule = validatedSchedule || decorateSchedule(target.class_id, await readErpSchedule(target.class_id, true));
          const byId = new Map(schedule.sessions.map(item => [item.erpSessionId, item]));
          if (schedule.ambiguous || changed.some(item => byId.get(item.erpSessionId)?.date !== item.date
            || ![0,1].includes(byId.get(item.erpSessionId)?.statusCode))) {
            throw new LearningError('ERP_SCHEDULE_MAPPING_CHANGED',
              'Dòng lịch ERP không thuộc lớp này hoặc ngày đã đổi; hãy tải lại lịch để xác nhận.', 409);
          }
        }
      }
      if ((testSources || []).length) {
        const target = await authorizeJourneyTarget(pool, {assignmentId,classId,reviewer});
        const current = await pool.query(fetchLearningJourneyPlanSql, [target.class_id]);
        const previousByNumber = new Map(normalizeJourneyTestSources(current.rows[0]?.test_sources)
          .map(item => [item.sessionNumber, item.testSlug]));
        const changed = testSources.filter(item => previousByNumber.get(item.sessionNumber) !== item.testSlug);
        if (changed.length) {
          if (!testSourceReader) {
            throw new LearningError('TEST_SOURCE_NOT_CONFIGURED',
              'Nguồn kết quả Test chưa được kết nối.', 503);
          }
          let available;
          try { available = await testSourceReader(target.class_id); }
          catch {
            throw new LearningError('TEST_SOURCE_UNAVAILABLE',
              'Chưa đọc được nguồn kết quả Test; hãy thử lại sau.', 503);
          }
          const slugs = new Set(available.map(item => item.testSlug));
          if (changed.some(item => !slugs.has(item.testSlug))) {
            throw new LearningError('TEST_SOURCE_MAPPING_CHANGED',
              'Bài Test không có kết quả thuộc lớp này; hãy tải lại nguồn Test.', 409);
          }
        }
      }
      return withTransaction(pool, async client => {
        const target = await authorizeJourneyTarget(client, {assignmentId,classId,reviewer});
        // Cùng khóa với publish, sau đó khóa phiếu theo ID trước kiểm usage.
        if (operationId) {
          await client.query('INSERT INTO learning.form_draft_class_lock VALUES ($1::bigint) ON CONFLICT DO NOTHING', [target.class_id]);
          await client.query('SELECT erp_course_class_id FROM learning.form_draft_class_lock WHERE erp_course_class_id=$1::bigint FOR UPDATE', [target.class_id]);
          const priorOperation = (await client.query('SELECT request_hash,next_plan FROM learning.journey_plan_change WHERE class_id=$1::bigint AND operation_id=$2::uuid', [target.class_id,operationId])).rows[0];
          if (priorOperation) {
            if (priorOperation.request_hash !== requestHash) throw new LearningError('JOURNEY_OPERATION_CONFLICT','Mã xác nhận đã dùng cho một bản chỉnh khác.',409);
            return {...priorOperation.next_plan,replayed:true};
          }
        }
        await client.query('SELECT id FROM learning.form_assignment WHERE erp_course_class_id=$1::bigint ORDER BY id FOR UPDATE', [target.class_id]);
        Object.assign(target, await authorizeJourneyTarget(client, {assignmentId,classId,reviewer}));
        const portalManaged=await portalFirstForClass(target.class_id);
        if (!portalManaged&&totalSessions < Number(target.highest_known_session || 0)) {
          throw new LearningError('JOURNEY_PLAN_TOO_SHORT',
            'Tổng số buổi nhỏ hơn số buổi cao nhất đã có dữ liệu.', 409);
        }
        const current = await client.query(fetchLearningJourneyPlanSql, [target.class_id]);
        const prior = current.rows[0];
        const datesToSave = normalizeJourneySessionDates(sessionDates ?? prior?.session_dates ?? []);
        if(portalManaged&&(expectedScheduleFingerprint||JSON.stringify(datesToSave)!==JSON.stringify(normalizeJourneySessionDates(prior?.session_dates))))
          throw new LearningError('PORTAL_SCHEDULE_MANAGED','Ngày học được đồng bộ từ Portal. Có thể lưu cấu hình Test.',409);
        const assignedNumbers = new Set(asArray(target.assignment_session_numbers).map(Number));
        const newByNumber = new Map(datesToSave.map(item => [item.sessionNumber, item]));
        const baseline = operationId ? (await client.query('SELECT erp_snapshot FROM learning.journey_plan_change WHERE class_id=$1::bigint ORDER BY id DESC LIMIT 1',[target.class_id])).rows[0]?.erp_snapshot : null;
        const oldTimes = new Map((baseline?.sessions || []).map(s=>[s.erpSessionId,s]));
        const newTimes = new Map((validatedSchedule?.sessions || []).map(s=>[s.erpSessionId,s]));
        for (const old of normalizeJourneySessionDates(prior?.session_dates)) {
          if (!assignedNumbers.has(old.sessionNumber)) continue;
          const next = newByNumber.get(old.sessionNumber);
          if (!next || (!operationId && next.erpSessionId !== old.erpSessionId)
            || (!old.erpSessionId && next.date !== old.date)) {
            throw new LearningError('ERP_ASSIGNED_SESSION_LOCKED',
              'Buổi đã có phiếu phải giữ ánh xạ đã chốt. Cần đối chiếu riêng trước khi đổi đích điểm danh.', 409);
          }
          const beforeTime=oldTimes.get(old.erpSessionId),afterTime=newTimes.get(old.erpSessionId);
          const changed = !next || next.erpSessionId !== old.erpSessionId || next.date !== old.date
            || (beforeTime && afterTime && (beforeTime.startsAt!==afterTime.startsAt || beforeTime.endsAt!==afterTime.endsAt));
          if (changed && next?.erpSessionId!==old.erpSessionId) {
            const usage = await client.query(`SELECT 1 FROM learning.form_assignment a WHERE a.erp_course_class_id=$1::bigint AND a.session_number=$2
              AND (EXISTS(SELECT 1 FROM learning.attempt t WHERE t.assignment_id=a.id)
                OR EXISTS(SELECT 1 FROM learning.portal_attendance_binding b WHERE b.assignment_id=a.id AND (b.write_started OR b.accepted_at IS NOT NULL)))`, [target.class_id,old.sessionNumber]);
            if (usage.rowCount) throw new LearningError('ERP_SESSION_IN_USE','Buổi đã có lượt làm hoặc điểm danh. Giữ dữ liệu và đối chiếu riêng trước khi đổi lịch.',409);
          }
        }
        const sourcesToSave = normalizeJourneyTestSources(testSources ?? prior?.test_sources ?? []);
        if (sourcesToSave.some(item => !testSessionNumbers.includes(item.sessionNumber))
          || new Set(sourcesToSave.map(item => item.sessionNumber)).size !== sourcesToSave.length
          || new Set(sourcesToSave.map(item => item.testSlug)).size !== sourcesToSave.length) {
          throw new LearningError('TEST_SOURCE_MAPPING_INVALID',
            'Mỗi bài Test phải ghép với đúng một buổi Test của lớp.', 409);
        }
        const mappedIds = datesToSave.map(item => item.erpSessionId).filter(Boolean);
        if (new Set(mappedIds).size !== mappedIds.length) {
          throw new LearningError('ERP_SCHEDULE_DUPLICATE_MAPPING',
            'Một dòng lịch ERP không thể gắn với hai buổi.', 409);
        }
        if (datesToSave.some(item => item.sessionNumber > totalSessions)) {
          throw new LearningError('JOURNEY_DATE_OUT_OF_RANGE',
            'Ngày đã xác nhận nằm ngoài tổng số buổi; hãy kiểm tra lại kế hoạch.', 409);
        }
        const same = prior && Number(prior.total_sessions) === totalSessions
          && JSON.stringify(asArray(prior.test_session_numbers).map(Number))
            === JSON.stringify(testSessionNumbers)
          && JSON.stringify(normalizeJourneyTestSources(prior.test_sources)) === JSON.stringify(sourcesToSave)
          && JSON.stringify(normalizeJourneySessionDates(prior.session_dates)) === JSON.stringify(datesToSave);
        if (Number(prior?.revision || 0) !== expectedRevision) {
          if (!operationId && same && Number(prior.revision) === expectedRevision + 1) {
            return {
              classId: target.class_id, className: target.class_name,
              highestKnownSession: Number(target.highest_known_session || 0),
              totalSessions, testSessionNumbers, testSources: sourcesToSave,
              sessionDates: datesToSave, revision: Number(prior.revision),
              confirmedBy: prior.confirmed_by_email, confirmedAt: prior.confirmed_at, replayed: true
            };
          }
          throw new LearningError('JOURNEY_PLAN_STALE',
            'Kế hoạch lớp đã được cập nhật; hãy tải lại trước khi lưu.', 409);
        }
        const saved = await client.query(saveLearningJourneyPlanSql,
          [target.class_id, totalSessions, testSessionNumbers, expectedRevision, reviewer.email,
            JSON.stringify(datesToSave), JSON.stringify(sourcesToSave)]);
        if (!saved.rowCount) {
          throw new LearningError('JOURNEY_PLAN_STALE',
            'Kế hoạch lớp đã được cập nhật; hãy tải lại trước khi lưu.', 409);
        }
        const readback = await client.query(fetchLearningJourneyPlanSql, [target.class_id]);
        const row = assertSingleRow(readback, 'JOURNEY_PLAN_READBACK_FAILED',
          'Chưa xác nhận được kế hoạch vừa lưu.', 500);
        if (Number(row.revision) !== expectedRevision + 1
          || Number(row.total_sessions) !== totalSessions
          || JSON.stringify(asArray(row.test_session_numbers).map(Number))
            !== JSON.stringify(testSessionNumbers)
          || JSON.stringify(normalizeJourneyTestSources(row.test_sources)) !== JSON.stringify(sourcesToSave)
          || JSON.stringify(normalizeJourneySessionDates(row.session_dates)) !== JSON.stringify(datesToSave)) {
          throw new LearningError('JOURNEY_PLAN_READBACK_MISMATCH',
            'Kế hoạch lưu không khớp dữ liệu đã gửi.', 500);
        }
        const outcome = {
          ...(portalManaged?{portalManaged:true}:{}),
          classId: target.class_id, className: target.class_name,
          highestKnownSession: Number(target.highest_known_session || 0),
          totalSessions, testSessionNumbers, testSources: sourcesToSave,
          sessionDates: datesToSave, revision: Number(row.revision),
          confirmedBy: row.confirmed_by_email, confirmedAt: row.confirmed_at, replayed: false
        };
        if (operationId) {
          // Các binding chưa dùng được cập nhật cùng transaction, không chuyển job đã nhận.
          for (const next of datesToSave) {
            const old = normalizeJourneySessionDates(prior?.session_dates).find(s=>s.sessionNumber===next.sessionNumber);
            if (old && old.date!==next.date) {
              const days=(Date.parse(next.date+'T00:00:00Z')-Date.parse(old.date+'T00:00:00Z'))/86400000;
              await client.query(`UPDATE learning.form_assignment SET
                opens_at=opens_at+($3 * interval '1 day'),closes_at=closes_at+($3 * interval '1 day')
                WHERE erp_course_class_id=$1::bigint AND session_number=$2
                AND NOT EXISTS(SELECT 1 FROM learning.attempt t WHERE t.assignment_id=learning.form_assignment.id)
                AND NOT EXISTS(SELECT 1 FROM learning.portal_attendance_binding b WHERE b.assignment_id=learning.form_assignment.id
                  AND (b.write_started OR b.accepted_at IS NOT NULL))`, [target.class_id,next.sessionNumber,days]);
            }
          }
          for (const next of datesToSave.filter(s=>s.erpSessionId)) await client.query(`UPDATE learning.portal_attendance_binding b
            SET target_session_id=$3::bigint,schedule_fingerprint=$4,revision=revision+1,updated_at=now()
            FROM learning.form_assignment a WHERE a.id=b.assignment_id AND a.erp_course_class_id=$1::bigint AND a.session_number=$2
            AND NOT b.write_started AND b.accepted_at IS NULL AND b.target_session_id<>$3::bigint`,
          [target.class_id,next.sessionNumber,next.erpSessionId,validatedSchedule?.fingerprint || expectedScheduleFingerprint || 'confirmed-plan']);
          await client.query(`INSERT INTO learning.journey_plan_change(class_id,operation_id,request_hash,previous_plan,next_plan,schedule_fingerprint,actor_email,erp_snapshot)
            VALUES($1::bigint,$2::uuid,$3,$4::jsonb,$5::jsonb,$6,$7,$8::jsonb)`,
          [target.class_id,operationId,requestHash,JSON.stringify(prior || null),JSON.stringify(outcome),validatedSchedule?.fingerprint || null,reviewer.email,JSON.stringify(validatedSchedule || null)]);
        }
        return outcome;
      });
    },

    async getCourseAnalytics({classId,reviewer,view},timing){
      const access=await pool.query(authorizeLearningClassSql,[reviewer.email,reviewer.canAccessAllClasses,classId]);
      const target=assertSingleRow(access,'CLASS_ACCESS_DENIED','Lớp không thuộc phạm vi được cấp quyền.',403);
      const result=await measureJourney(timing,'analyticsMs',()=>readCourseAnalytics({
        pool,classId:target.class_id,view,
        readNotes:comments?()=>comments.readComments(target.class_id):null,
        readBindings:comments?async()=>await portalFirstForClass(target.class_id)?readPortalCommentBindings(pool,target.class_id):[]:null
      }));
      if(timing){timing.classId=target.class_id;timing.worksheets=result.forms.length;}
      return result;
    },

    async getCourseOverview({classId,reviewer}) {
      const access=await pool.query(authorizeLearningClassSql,[reviewer.email,reviewer.canAccessAllClasses,classId]);
      const target=assertSingleRow(access,'CLASS_ACCESS_DENIED','Lớp không thuộc phạm vi được cấp quyền.',403);
      await refreshClassRoster?.(classId).catch(()=>null);
      const [plan,roster,status]=await Promise.all([
        pool.query(fetchLearningJourneyPlanSql,[classId]),readCourseCurrentRoster(pool,classId),
        pool.query(fetchCourseOverviewSql,[classId])]);
      const overview=buildCourseOverview({classId:target.class_id,className:target.class_name,plan:plan.rows[0],
        currentRoster:roster.rows,rows:status.rows});
      const mapped=normalizeJourneyTestSources(plan.rows[0]?.test_sources);
      if (mapped.length||testResultReader?.readAllClass) {
        overview.testCoverage='temporarily_unavailable';
        if (testResultReader?.readClass) {
          try {
            const results=testResultReader.readAllClass?await testResultReader.readAllClass({classId,studentRefs:overview.students.map(s=>s.studentRef)}):await testResultReader.readClass({classId,studentRefs:overview.students.map(s=>s.studentRef),testSlugs:mapped.map(source=>source.testSlug)});
            const bySlug=new Map(mapped.map(source=>[source.testSlug,source.sessionNumber]));
            const model=buildCourseOverview({classId:target.class_id,className:target.class_name,plan:plan.rows[0],
              currentRoster:roster.rows,rows:status.rows,testCoverage:'connected',
              testResults:results.filter(item=>bySlug.has(item.result.testSlug)).map(item=>({...item,sessionNumber:bySlug.get(item.result.testSlug)}))});
            if(testResultReader.readAllClass)for(const student of model.students)student.externalTests=results.filter(item=>item.studentRef===student.studentRef).map(item=>item.result);
            return attachComments(await attachPortalTests(await attachCurrentSchedule(model,classId),classId),target.class_id,null,reviewer);
          } catch { /* Nguồn Test lỗi không chặn xem dữ liệu Progress Log của lớp. */ }
        }
      }
      return attachComments(await attachPortalTests(await attachCurrentSchedule(overview,classId),classId),target.class_id,null,reviewer);
    },

    async getCourseSessionDetail({classId,sessionNumber,studentRef,reviewer}) {
      const overview=await this.getCourseOverview({classId,reviewer});
      const student=overview.students.find(person=>person.studentRef===studentRef);
      const cell=student?.cells.find(item=>item.sessionNumber===sessionNumber);
      if (!cell) throw new LearningError('JOURNEY_STUDENT_NOT_FOUND','Không tìm thấy học viên/buổi trong lớp này.',404);
      const result=await pool.query(fetchCourseSessionDetailSql,[classId,sessionNumber,studentRef]);
      if (result.rowCount>1) throw new LearningError('JOURNEY_SESSION_CONFLICT','Buổi có nhiều phiếu; cần đối chiếu trước khi mở bài.',409);
      const row=result.rows[0];
      const session=overview.sessions.find(item=>item.sessionNumber===sessionNumber);
      const hasPortalContext=session?.erpSessionId&&comments&&(await commentPortalSessionForClass(classId)
        ||(await readPortalCommentBindings(pool,classId)).some(binding=>Number(binding.session_number)===sessionNumber
          &&binding.portal_session_id===session.erpSessionId));
      return {classId,student:{studentRef,name:student.name,discriminator:student.discriminator},sessionNumber,
        status:cell.status,sessionDate:session?.sessionDate||null,
        ...(row?.assignment_id?{assignmentId:row.assignment_id}:{}),
        ...(hasPortalContext?{portalSessionId:session.erpSessionId}:{}),
        ...(overview.portalSchedule?.links?.some(link=>link.storageSessionNumber===sessionNumber
          &&(link.historyConflict||link.reviewRequired))?{commentTargetNeedsReview:true}:{}),
        ...(session?.portalSessionNumber?{displaySessionNumber:session.portalSessionNumber}:{}),
        testResult:cell.testResult,testCoverage:overview.testCoverage,
        definition:row?parseFormDefinition(asObject(row.public_definition)):null,
        submissionId:row?.submission_id||null,responses:asObject(row?.responses),
        gradingItems:asArray(row?.grading_items),teacherSessionFeedback:row?.teacher_session_feedback||null,
        ...(comments?{results:await resultsForClass(String(classId))}:{}),
        sessionComment:cell.sessionComment||null};
    },

    async getQuestionAnalytics({assignmentId, reviewer, summaryOnly = false, itemVersionId = null, submittedParts = false, draftAnalytics = false, displayTimingClassIds = []}) {
      const access = await pool.query(authorizeLearningJourneyPlanAssignmentSql,
        [assignmentId,reviewer.email,reviewer.canAccessAllClasses]);
      assertSingleRow(access,'ASSIGNMENT_ACCESS_DENIED','Không tìm thấy phiếu trong phạm vi được cấp quyền.',404);
      const classId = String(access.rows[0].class_id);
      const answerTree=(await resultsForClass(classId)).tree===true;
      const includeDrafts = draftAnalytics && draftAnalyticsClassIds.includes(classId);
      const includeCheckpoints = includeDrafts || submittedParts && (answerTree||checkpointAnalyticsClassIds.includes(classId));
      const definition = await pool.query(`SELECT assignment.session_number,version.public_definition,grading.private_definition FROM learning.form_assignment AS assignment
        JOIN learning.form_version AS version ON version.id = assignment.form_version_id
        LEFT JOIN learning.form_grading_key grading ON grading.form_version_id=version.id WHERE assignment.id = $1::uuid;`,[assignmentId]);
      const version = asObject(definition.rows[0].public_definition);
      const item = itemVersionId && version.blocks.flatMap(block => block.items).find(question => question.itemVersionId === itemVersionId);
      if (itemVersionId && !item) throw new LearningError('QUESTION_NOT_FOUND','Câu hỏi không thuộc phiên bản phiếu này.',404);
      const includeDisplayRevision = includeDrafts && displayTimingClassIds.includes(classId);
      const detailSql = includeDisplayRevision ? fetchQuestionResponsesWithDisplayRevisionSql
        : includeDrafts ? fetchQuestionResponsesWithDraftsSql
        : includeCheckpoints ? fetchQuestionResponsesWithCheckpointsSql : fetchQuestionResponsesSql;
      const summarySql = includeDrafts ? fetchQuestionAnalyticsWithDraftsSql
        : includeCheckpoints ? fetchQuestionAnalyticsWithCheckpointsSql : fetchQuestionAnalyticsSql;
      const students = item
        ? await pool.query(detailSql, [assignmentId, itemVersionId, item.interactionConfig?.visibleWhenItemVersionId || null])
        : await pool.query(summarySql, [assignmentId]);
      const checkpointGradingErrors = new Set();
      const analytics = buildQuestionAnalytics({assignmentId, definition:version,
        gradingKey:asObject(definition.rows[0].private_definition), students:students.rows, summaryOnly, itemVersionId, answerTree, includeCheckpoints, includeDrafts,
        onCheckpointGradingError:code=>checkpointGradingErrors.add(code)});
      if(checkpointGradingErrors.size) {
        logger?.warn?.(JSON.stringify({type:'progress_log_checkpoint_grading',assignmentId,
          formVersionId:analytics.formVersionId,codes:[...checkpointGradingErrors]}));
      }
      if (!item) return analytics;
      return {assignmentId, classId:String(access.rows[0].class_id), sessionNumber:Number(definition.rows[0].session_number),
        formVersionId:analytics.formVersionId, capturedAt:analytics.capturedAt,
        ...(includeDisplayRevision && students.rows[0]?.displayRevision ? {displayRevision:students.rows[0].displayRevision} : {}),
        ...analytics.items[0]};
    },

    async getTeacherDashboard({ assignmentId, reviewer },timing) {
      const result = await pool.query(fetchLearningTeacherDashboardSql, [
        assignmentId,
        reviewer.email,
        reviewer.canAccessAllClasses
      ]);
      const row = assertSingleRow(result, 'ASSIGNMENT_ACCESS_DENIED', 'Không tìm thấy phiếu trong phạm vi được cấp quyền.', 404);
      const scoreRows = await pool.query(fetchLearningAssignmentCheckpointScoresSql, [assignmentId]);
      const commentClass=comments?await pool.query('SELECT erp_course_class_id::text AS class_id FROM learning.form_assignment WHERE id=$1::uuid',[assignmentId]):null;
      const commentClassId=commentClass?.rows[0]?.class_id;
      const [notes, portalTarget]=await Promise.all([
        comments?comments.readComments(commentClassId):[],
        commentClassId&&await portalFirstForClass(commentClassId)
          ?pool.query('SELECT portal_session_id::text FROM learning.form_assignment_portal_target WHERE assignment_id=$1::uuid',[assignmentId])
          :null
      ]);
      const portalSessionId=portalTarget?.rows[0]?.portal_session_id;
      const [bindings, schedule]=portalSessionId?await Promise.all([
        readPortalCommentBindings(pool,commentClassId),
        readPortalSchedule(commentClassId).catch(()=>null)
      ]):[[],null];
      const displaySessionNumber=schedule?.sessions.find(slot=>slot.erpSessionId===portalSessionId
        &&slot.proposalEligible)?.erpSessionNumber;
      const conflict=bindings.some(binding=>Number(binding.session_number)===Number(row.session_number)
        &&binding.portal_session_id!==portalSessionId);
      const noteMap=new Map(notes.filter(note=>!conflict&&note.sessionNumber===Number(row.session_number))
        .map(note=>[note.studentRef,note]));
      const features=comments?await resultsForClass(commentClassId):{};
      let stats=null;
      if(features.speaking){
        try{
          stats=await results.summary(pool,{classId:commentClassId,sessionNumber:Number(row.session_number),
            assignmentId,portalSessionId},asArray(row.students).map(student=>student.studentRef));
        }catch{ /* Preserve the worksheet and show a separate, retryable history error. */ }
      }
      const scoresByStudent = new Map();
      for (const scoreRow of scoreRows.rows) {
        const definition = studentFeedbackDefinition(scoreRow.public_definition, scoreRow.answer_release_override);
        const block = definition.blocks.find(item => item.blockId === scoreRow.block_id);
        if (!block) continue;
        const gradingKey = parseFormGradingKey(asObject(scoreRow.private_definition));
        // The release policy gates learner feedback. The teacher already sees
        // submitted items in analytics and also needs the aggregate for this block.
        let graded = gradeCheckpoint(definition, gradingKey, block, scoreRow.response_payload);
        if (!graded && features.speaking && definition.answerReleasePolicy !== 'immediate') {
          const totals = gradeLearningSubmission({
            definition: { ...definition, blocks: [block] },
            gradingKey,
            responses: asObject(scoreRow.response_payload)
          });
          if (totals.summary?.maxScore > 0) graded = totals;
        }
        if (!graded) continue;
        const current = scoresByStudent.get(scoreRow.student_ref) || [];
        current.push({ blockId: block.blockId, checkpoint: block.checkpoint,
          ...(features.speaking&&graded.summary?.maxScore>0?
            {scoreEarned:graded.summary.scoreEarned,maxScore:graded.summary.maxScore}:{}),
          correct: graded.items.filter(item => item.verdict === 'correct').length,
          total: graded.items.filter(item => item.maxScore > 0).length });
        scoresByStudent.set(scoreRow.student_ref, current);
      }
      const submission=await readSubmissionWindow(pool,row.assignment_id,{withClass:true});
      if(timing){
        timing.classId=submission.classId;
        timing.boardTrace=sha256(String(row.assignment_id)).slice(0,16);
        timing.boardRevision=row.board_revision;
      }
      const submissionWindow=await resolvePortalWindow(pool,row.assignment_id,submission.classId,submission.window,{forDisplay:true,timing});
      return {
        assignmentId: row.assignment_id,
        title: row.title,
        sessionNumber: Number(row.session_number),
        classId:submission.classId,
        ...(features.tree||features.speaking?{results:features}:{}),
        ...(portalSessionId&&(await commentPortalSessionForClass(commentClassId)
          ||bindings.some(binding=>Number(binding.session_number)===Number(row.session_number)
            &&binding.portal_session_id===portalSessionId))?{portalSessionId}:{}),
        ...(displaySessionNumber?{displaySessionNumber}:{}),
        journeyCommentsEnabled,
        className: row.class_name,
        publicToken: row.public_token,
        status: row.status,submissionWindow,
        formVersionId: row.form_version_id,
        definition: parseFormDefinition(asObject(row.public_definition)),
        blockReleases: asArray(row.block_releases),
        classInsights: asArray(row.class_insights),
        students: asArray(row.students).map(student => ({
          ...student,
          ...(features.speaking?{speakingStats:stats?.get(student.studentRef)||{unavailable:true}}:{}),
          sessionComment:noteMap.get(student.studentRef)||null,
          checkpointScores: scoresByStudent.get(student.studentRef) || []
        }))
      };
    },

    async getTeacherLiveDrafts({ assignmentId, reviewer, studentRefs = null }) {
      const result = await pool.query(studentRefs ? fetchLearningTeacherLiveDraftDeltaSql : fetchLearningTeacherLiveDraftsSql, [
        assignmentId,
        reviewer.email,
        reviewer.canAccessAllClasses,
        ...(studentRefs ? [studentRefs] : [])
      ]);
      const row = assertSingleRow(
        result,
        'ASSIGNMENT_ACCESS_DENIED',
        'Không tìm thấy phiếu trong phạm vi được cấp quyền.',
        404
      );
      const assignment=comments?await pool.query('SELECT erp_course_class_id::text AS class_id,session_number FROM learning.form_assignment WHERE id=$1::uuid',[assignmentId]):null;
      const notes=comments?await comments.readComments(assignment.rows[0].class_id):[];
      const noteMap=new Map(notes.filter(note=>note.sessionNumber===Number(assignment?.rows[0]?.session_number)).map(note=>[note.studentRef,note]));
      return {
        assignmentId: row.assignment_id,
        generatedAt: row.generated_at,
        students: asArray(row.students).map(student=>({...teacherLiveStudent(student),...(comments?{sessionComment:noteMap.get(student.studentRef)||null}:{})}))
      };
    },

    async sendTeacherSessionFeedback({ assignmentId, studentRef, noteText, expectedRevision,
      operationId, reviewer }) {
      return withTransaction(pool, async client => {
        // Khóa bản ghi lớp–học viên để hai lần gửi đồng thời không ghi đè nhau.
        const target = await client.query(authorizeLearningSessionFeedbackTargetSql, [
          assignmentId, studentRef, reviewer.email, reviewer.canAccessAllClasses
        ]);
        assertSingleRow(target, 'SESSION_FEEDBACK_ACCESS_DENIED',
          'Không tìm thấy học viên trong phiếu bạn được phân công.', 403);

        if(comments)await client.query(`SELECT pg_advisory_xact_lock(hashtextextended(
          'speaking:'||erp_course_class_id::text||':'||$2::uuid::text,0)) FROM learning.form_assignment WHERE id=$1::uuid`,
          [assignmentId,studentRef]);
        const prior = await client.query(findLearningSessionFeedbackByOperationSql, [operationId]);
        if (prior.rowCount) {
          const row = prior.rows[0];
          if (row.assignment_id !== assignmentId || row.student_ref !== studentRef
            || row.note_text !== noteText || row.revision !== expectedRevision + 1) {
            throw new LearningError('SESSION_FEEDBACK_IDEMPOTENCY_CONFLICT',
              'Mã thao tác đã được dùng cho nhận xét khác.', 409);
          }
          return { revision: row.revision, noteText: row.note_text, sentAt: row.sent_at,
            studentRef: row.student_ref, replayed: true };
        }

        const latest = await client.query(fetchLatestLearningSessionFeedbackSql,
          [assignmentId, studentRef]);
        const currentRevision = Number(latest.rows[0]?.revision || 0);
        if (currentRevision !== expectedRevision) {
          throw new LearningError('SESSION_FEEDBACK_STALE',
            'Nhận xét đã thay đổi; hãy mở lại bài trước khi gửi.', 409);
        }
        await client.query(insertLearningSessionFeedbackSql, [
          crypto.randomUUID(), assignmentId, studentRef, currentRevision + 1,
          noteText, reviewer.email, operationId
        ]);
        const readback = await client.query(findLearningSessionFeedbackByOperationSql,
          [operationId]);
        const saved = assertSingleRow(readback, 'SESSION_FEEDBACK_READBACK_FAILED',
          'Chưa xác nhận được nhận xét vừa gửi.', 500);
        if (saved.assignment_id !== assignmentId || saved.student_ref !== studentRef
          || saved.note_text !== noteText || Number(saved.revision) !== currentRevision + 1) {
          throw new LearningError('SESSION_FEEDBACK_READBACK_MISMATCH',
            'Nhận xét lưu không khớp dữ liệu đã gửi.', 500);
        }
        return { revision: Number(saved.revision), noteText: saved.note_text,
          sentAt: saved.sent_at, studentRef: saved.student_ref, replayed: false };
      });
    },

    async createStudentProgressLink({ assignmentId, studentRef, accessToken, expiresInDays,
      reviewer, operationId }) {
      const tokenHash = sha256(accessToken);
      const operationKey = `student-progress-link:${operationId}`;
      const idempotencyKey = `${operationKey}:write`;
      const expiresAt = new Date(Date.now() + (expiresInDays * 86_400_000)).toISOString();
      return withTransaction(pool, async client => {
        const targetResult = await client.query(authorizeLearningProgressLinkTargetSql, [
          assignmentId,
          studentRef,
          reviewer.email,
          reviewer.canAccessAllClasses
        ]);
        const target = assertSingleRow(
          targetResult,
          'STUDENT_PROGRESS_ACCESS_DENIED',
          'Không tìm thấy học viên trong lớp bạn được phân công.',
          403
        );

        const existingResult = await client.query(findLearningProgressAccessByOperationSql, [operationKey]);
        if (existingResult.rowCount) {
          const existing = existingResult.rows[0];
          if (existing.class_id !== target.class_id
            || existing.student_ref !== target.student_ref
            || existing.token_hash !== tokenHash) {
            throw new LearningError(
              'PROGRESS_LINK_IDEMPOTENCY_CONFLICT',
              'Mã thao tác đã được dùng cho một link khác.',
              409
            );
          }
          return {
            accessId: existing.id,
            accessToken,
            studentRef: existing.student_ref,
            studentName: target.student_name,
            classId: existing.class_id,
            className: target.class_name,
            status: existing.status,
            expiresAt: existing.expires_at,
            replayed: true
          };
        }

        const accessId = crypto.randomUUID();
        await client.query(revokeLearningProgressAccessSql, [target.class_id, target.student_ref]);
        const savedResult = await client.query(rotateLearningProgressAccessSql, [
          accessId,
          target.class_id,
          target.student_ref,
          tokenHash,
          expiresAt,
          reviewer.email,
          operationKey,
          idempotencyKey
        ]);
        assertSingleRow(savedResult, 'PROGRESS_LINK_NOT_CREATED', 'Không tạo được link hành trình.', 500);

        const readbackResult = await client.query(findLearningProgressAccessByOperationSql, [operationKey]);
        const readback = assertSingleRow(
          readbackResult,
          'PROGRESS_LINK_READBACK_FAILED',
          'Không xác nhận được link vừa tạo.',
          500
        );
        if (readback.id !== accessId
          || readback.class_id !== target.class_id
          || readback.student_ref !== target.student_ref
          || readback.token_hash !== tokenHash
          || readback.status !== 'active') {
          throw new LearningError('PROGRESS_LINK_IDENTITY_MISMATCH', 'Link vừa tạo không khớp học viên.', 500);
        }
        return {
          accessId,
          accessToken,
          studentRef: target.student_ref,
          studentName: target.student_name,
          classId: target.class_id,
          className: target.class_name,
          status: readback.status,
          expiresAt: readback.expires_at,
          replayed: false
        };
      });
    },

    async overrideAttendance({ assignmentId, studentRef, status, reason, reviewer, operationKey }) {
      return withTransaction(pool, async client => {
      await client.query('SELECT id FROM learning.form_assignment WHERE id=$1::uuid FOR UPDATE', [assignmentId]);
      const result = await client.query(overrideLearningAttendanceSql, [
        assignmentId,
        studentRef,
        status,
        reason,
        reviewer.email,
        reviewer.canAccessAllClasses,
        operationKey
      ]);
      const row = assertSingleRow(result, 'ATTENDANCE_OVERRIDE_DENIED', 'Không thể cập nhật điểm danh cho học viên này.', 403);
      if (row.portal_sync_queued && !row.replayed) await guardAssignmentSchedule(client, assignmentId, true);
      return {
        assignmentId: row.assignment_id,
        studentRef: row.student_ref,
        status: row.status,
        reason: row.current_reason,
        decidedBy: row.decided_by_email,
        decidedAt: row.decided_at,
        portalSyncQueued: row.portal_sync_queued,
        replayed: row.replayed
      };
      });
    },

    async releasePartAnswers({assignmentId,blockId,reviewer}) {
      const result = await pool.query(releasePartAnswersSql,[assignmentId,blockId,reviewer.email,reviewer.canAccessAllClasses]);
      assertSingleRow(result,'ANSWER_RELEASE_DENIED','Không thể mở đáp án phần này.',403);
      return {assignmentId,blockId,answersReleased:true};
    },

    async setBlockRelease({ assignmentId, blockId, status, reviewer, operationId }) {
      const idempotencyKey = `block-release:${operationId}`;
      const result = await pool.query(updateLearningBlockReleaseSql, [
        assignmentId,
        blockId,
        status,
        idempotencyKey,
        reviewer.email,
        reviewer.canAccessAllClasses,
        `block-release:${assignmentId}:${blockId}:${operationId}`
      ]);
      const row = assertSingleRow(result, 'BLOCK_RELEASE_DENIED', 'Không thể đổi trạng thái phần này.', 403);
      return {
        assignmentId: row.assignment_id,
        blockId: row.block_id,
        checkpoint: Number(row.checkpoint),
        status: row.status,
        releaseVersion: Number(row.release_version),
        releasedAt: row.released_at || null
      };
    },

    async markReportDelivered({ reportId, assignmentId, studentRef, reviewer, operationId }) {
      const idempotencyKey = `report-delivery:${operationId}`;
      const result = await pool.query(markLearningReportDeliveredSql, [
        reportId,
        assignmentId,
        studentRef,
        idempotencyKey,
        `report-delivery:${reportId}:${operationId}`,
        reviewer.email,
        reviewer.canAccessAllClasses
      ]);
      const row = assertSingleRow(result, 'REPORT_DELIVERY_DENIED', 'Không thể xác nhận đã gửi tổng kết này.', 403);
      return {
        reportId: row.report_id,
        studentRef: row.student_ref,
        channel: row.channel,
        status: row.status,
        sentBy: row.sent_by_email,
        sentAt: row.sent_at
      };
    },

    async saveTeacherHumanNote({ reportId, assignmentId, studentRef, noteText, reviewer }) {
      const result = await pool.query(upsertLearningTeacherHumanNoteSql, [
        reportId,
        assignmentId,
        studentRef,
        noteText,
        reviewer.email,
        reviewer.canAccessAllClasses
      ]);
      const row = assertSingleRow(result, 'TEACHER_NOTE_DENIED', 'Không thể lưu lời nhắn cho tổng kết này.', 403);
      return {
        reportId: row.report_id,
        teacherEmail: row.teacher_email,
        noteText: row.note_text,
        updatedAt: row.updated_at
      };
    }
  };
}
