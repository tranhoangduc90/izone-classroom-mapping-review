import { OAuth2Client } from 'google-auth-library';
import { SpeakingHomeworkError } from './speaking-homework.js';
import { classroomSpeakingCard, speakingDocumentCodes } from './speaking-independent-documents.js';


const nativeDoc = 'application/vnd.google-apps.document';
const googleId = /^[1-9][0-9]{0,31}$/;
const fileId = /^[A-Za-z0-9_-]{5,120}$/;
const submissionId = /^[A-Za-z0-9_-]{1,200}$/;
const fail = (code, message, status = 409) => { throw new SpeakingHomeworkError(code, message, status); };
const hasEmail = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+$/.test(value);
const isId = (value, pattern) => typeof value === 'string' && pattern.test(value);

export function createSpeakingClassroomGoogle(credentials, call = fetch) {
  const auth = new OAuth2Client(credentials.clientId, credentials.clientSecret);
  auth.setCredentials({ refresh_token: credentials.refreshToken });
  async function get(url) {
    const { token } = await auth.getAccessToken();
    if (!token) fail('CLASSROOM_SOURCE_UNAVAILABLE', 'Chưa xác minh được tài khoản Google của hệ thống.', 503);
    const res = await call(url, {
      redirect: 'error', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(7500),
    });
    if (res.status === 429) fail('CLASSROOM_SOURCE_BUSY', 'Google đang giới hạn lượt đọc nguồn Classroom.', 503);
    if ([403,404].includes(res.status)) fail('CLASSROOM_SOURCE_FORBIDDEN', 'Tài khoản hệ thống chưa đọc được nguồn Classroom này.', 403);
    if (!res.ok) fail('CLASSROOM_SOURCE_UNAVAILABLE', 'Chưa đọc được nguồn Google Classroom.', 503);
    return res.json();
  }
  const classroom = 'https://classroom.googleapis.com/v1/courses/';
  return {
    course: id => get(classroom + encodeURIComponent(id)),
    teacher: id => get(classroom + encodeURIComponent(id) + '/teachers/me'),
    teacherByAccount: (id,email) => get(classroom + encodeURIComponent(id) + '/teachers/' + encodeURIComponent(email)),
    coursework: (id, work) => get(classroom + encodeURIComponent(id) + '/courseWork/' + encodeURIComponent(work)),
    submission: (id, work, submission) => get(classroom + encodeURIComponent(id) + '/courseWork/' +
      encodeURIComponent(work) + '/studentSubmissions/' + encodeURIComponent(submission)),
    student: (id, user) => get(classroom + encodeURIComponent(id) + '/students/' + encodeURIComponent(user)),
    async learnerCanRead(id,email) {
      let pageToken;
      for(let page=0;page<5;page++){
        const params=new URLSearchParams({
          pageSize:'100',supportsAllDrives:'true',
          fields:'nextPageToken,permissions(type,role,emailAddress,deleted,pendingOwner,expirationTime)',
          ...(pageToken?{pageToken}:{}),
        });
        const acl=await get('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id)+'/permissions?'+params);
        if(acl.permissions?.some(p=>p.type==='user'&&['reader','commenter','writer'].includes(p.role)&&
          p.emailAddress?.toLowerCase()===email&&!p.deleted&&!p.pendingOwner&&
          (!p.expirationTime||Date.parse(p.expirationTime)>Date.now())))return true;
        if(!acl.nextPageToken||acl.nextPageToken===pageToken)return false;
        pageToken=acl.nextPageToken;
      }
      return false;
    },
    file: id => get('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?fields=id,mimeType,owners(emailAddress),trashed&supportsAllDrives=true'),
  };
}

export function createSpeakingClassroomSource({google,documents,catalogue,submittedReopenCourseIds=[],submittedOwnerEmails=[]}) {
  const allRegisteredCourses=Array.isArray(submittedReopenCourseIds)&&
    submittedReopenCourseIds.length===1&&submittedReopenCourseIds[0]==='*';
  if(!Array.isArray(submittedReopenCourseIds)||!allRegisteredCourses&&submittedReopenCourseIds.some(id=>!isId(id,googleId))||
    !Array.isArray(submittedOwnerEmails)||submittedOwnerEmails.some(email=>!hasEmail(email)||email!==email.toLowerCase()))
    throw Error('SPEAKING_CLASSROOM_SUBMITTED_SCOPES_INVALID');
  async function coursework({ courseId, courseWorkId, assignmentCode }, {registeredMapping, requireUnmapped=false}={}) {
    if (!isId(courseId, googleId) || !isId(courseWorkId, googleId))
      fail('CLASSROOM_SOURCE_INVALID', 'Mã lớp hoặc Coursework chưa hợp lệ.', 400);
    let mapping=await catalogue.classroomMapping(courseId,courseWorkId);
    if(mapping?.state==='existing') {
      if(!registeredMapping || mapping.assignmentCode!==assignmentCode)
        fail('CLASSROOM_SPEAKING_EXISTING_SOURCE','Bài Classroom đã có đăng ký Speaking. Kiểm biên nhận qua đường đã phục vụ.');
      mapping=registeredMapping;
    }
    if(requireUnmapped && mapping?.state==='mapped')
      fail('CLASSROOM_SPEAKING_USE_NAME_PICKER','Lớp đã ghép ERP dùng bảng chọn lớp và tên để mở Speaking.');
    if(!['unmapped','mapped'].includes(mapping?.state))
      fail('CLASSROOM_ERP_REVIEW_REQUIRED','Lớp cần đối soát trước khi xác minh qua Classroom.');
    const [course, teacher, work] = await Promise.all([
      google.course(courseId), google.teacher(courseId), google.coursework(courseId, courseWorkId),
    ]);
    if (course?.id !== courseId || course.courseState !== 'ACTIVE' || !course.name?.trim()
        || teacher?.courseId !== courseId || !isId(teacher.userId, googleId))
      fail('CLASSROOM_COURSE_NOT_MANAGED', 'Chưa xác minh được lớp đang hoạt động và quyền giảng viên.');
    if (work?.id !== courseWorkId || work.courseId !== courseId || work.state !== 'PUBLISHED'
        || work.workType !== 'ASSIGNMENT' || !work.title?.trim() || !Number.isFinite(Date.parse(work.updateTime)))
      fail('CLASSROOM_WORK_NOT_PUBLISHED', 'Nguồn chưa phải Coursework đã giao của đúng lớp.');
    return { course, work, mapping };
  }

  async function selectDocument(ids, assignmentCode, verifyFile) {
    const candidates = [];
    for (const id of ids) {
      const file = await google.file(id);
      if (file?.id !== id || file.trashed)
        fail('CLASSROOM_DOCUMENT_SOURCE_CHANGED', 'File Google Drive đã đổi hoặc không còn dùng được.');
      if (file.mimeType !== nativeDoc) continue;
      if (verifyFile) await verifyFile(file);
      candidates.push(file);
    }
    const matches = [];
    for (const file of candidates) {
      const id = file.id;
      const document = await documents.get(id);
      if (document?.documentId !== id)
        fail('CLASSROOM_DOCUMENT_SOURCE_CHANGED', 'Nội dung Google Docs không khớp file đã xác minh.');
      if (speakingDocumentCodes(document).includes(assignmentCode)) {
        const region = classroomSpeakingCard(document, { documentId: id, assignmentCode, allowReadOnly:true });
        matches.push({ file, region, document });
      }
    }
    if (matches.length !== 1)
      fail('SPEAKING_CTA_SOURCE_AMBIGUOUS', 'Cần đúng một bản Docs có mã Speaking và vùng CTA hợp lệ.');
    return matches[0];
  }

  function materialIds(work) {
    const ids = (work.materials || []).filter(row => row.driveFile?.shareMode === 'STUDENT_COPY')
      .map(row => row.driveFile?.driveFile?.id);
    if (!ids.length || ids.length > 20 || ids.some(id => !isId(id,fileId)) || new Set(ids).size !== ids.length)
      fail('CLASSROOM_COPY_TEMPLATE_INVALID', 'Không xác định được mẫu Classroom dùng để tạo bản sao cá nhân.');
    return ids;
  }

  async function inspect(input, options) {
    const { courseId, courseWorkId, assignmentCode, sourceVersion, templateDocumentId } = input;
    const { course, work } = await coursework(input,options);
    if (sourceVersion && work.updateTime !== sourceVersion)
      fail('CLASSROOM_COURSEWORK_CHANGED', 'Giáo viên vừa cập nhật Coursework. Lượt tiếp theo sẽ đọc lại mẫu.');
    const chosen = await selectDocument(materialIds(work), assignmentCode);
    if (chosen.file.id !== templateDocumentId)
      fail('CLASSROOM_COPY_TEMPLATE_CHANGED', 'Mẫu mang mã Speaking không khớp bản ghi quét.');
    return { courseId, courseWorkId, assignmentCode, className: course.name, title: work.title,
      templateDocumentId, sourceVersion: work.updateTime };
  }

  async function verifyCopy(input, assignment, {includeDocument=false,registeredMapping,requireUnmapped=false,issuedCopy}={}) {
    const { courseId, courseWorkId, submissionId: submitted, googleUserId, documentId, assignmentCode } = input;
    if (!isId(submitted, submissionId) || !isId(googleUserId, googleId) || !isId(documentId, fileId))
      fail('CLASSROOM_COPY_INVALID', 'Mã bản nộp, người học hoặc Docs chưa hợp lệ.', 400);
    observeBinding(assignment, input);
    const { course, work, mapping } = await coursework(input,{registeredMapping,requireUnmapped});
    const templates = materialIds(work);
    if (templates.includes(documentId) ||
        (work.assigneeMode === 'INDIVIDUAL_STUDENTS' && !work.individualStudentsOptions?.studentIds?.includes(googleUserId)))
      fail('CLASSROOM_COPY_NOT_ASSIGNED', 'File không phải bản Docs cá nhân được giao cho học viên.');
    const [, submission, student] = await Promise.all([
      selectDocument(templates, assignmentCode), google.submission(courseId, courseWorkId, submitted), google.student(courseId, googleUserId),
    ]);
    if (submission?.id !== submitted || submission.courseId !== courseId || submission.courseWorkId !== courseWorkId
        || submission.userId !== googleUserId || student?.courseId !== courseId || student.userId !== googleUserId
        || student.profile?.id !== googleUserId || !hasEmail(student.profile.emailAddress) || !student.profile.name?.fullName?.trim())
      fail('CLASSROOM_COPY_OWNER_CHANGED', 'Bản nộp không khớp chủ đã xác minh trên Classroom.');
    let erpIdentity=null;
    if(mapping.state==='mapped'){
      erpIdentity=await catalogue.classroomMember({
        courseId,classId:mapping.classId,googleUserId,email:student.profile.emailAddress,
      });
      if(erpIdentity?.state!=='mapped'||erpIdentity.classId!==mapping.classId||
          erpIdentity.classCode!==mapping.classCode||!erpIdentity.studentRef)
        fail('CLASSROOM_ERP_REVIEW_REQUIRED','Tài khoản Classroom chưa khớp đúng hồ sơ ERP đã duyệt.',403);
    }
    const attachments = (submission.assignmentSubmission?.attachments || []).map(row => row.driveFile?.id).filter(Boolean);
    if (!attachments.includes(documentId) || attachments.length > 20 || new Set(attachments).size !== attachments.length
        || attachments.some(id => !isId(id,fileId)))
      fail('CLASSROOM_COPY_ATTACHMENT_CHANGED', 'Docs cá nhân không khớp bản nộp hiện hành.');
    const studentEmail=student.profile.emailAddress.toLowerCase();
    // Only the entry flow supplies an issued link from the registered copy.
    const reopening=Boolean(issuedCopy?.ctaUrl && issuedCopy.tabId && !requireUnmapped);
    const verifyFile=async file=>{
      const owner=file.owners?.length===1?file.owners[0]?.emailAddress?.toLowerCase():null;
      if(owner===studentEmail)return;
      if(!owner||!reopening||file.id!==documentId||submission.state!=='TURNED_IN'||
        !allRegisteredCourses&&!submittedReopenCourseIds.includes(courseId)||
        !submittedOwnerEmails.includes(owner)||!isId(course.ownerId,googleId))
        fail('CLASSROOM_COPY_OWNER_CHANGED','Chủ Google Drive chưa khớp học viên Classroom.');
      const holdingTeacher=await google.teacherByAccount(courseId,course.ownerId);
      if(holdingTeacher?.courseId!==courseId||holdingTeacher.userId!==course.ownerId||
        holdingTeacher.profile?.id!==course.ownerId||holdingTeacher.profile.emailAddress?.toLowerCase()!==owner)
        fail('CLASSROOM_SUBMITTED_OWNER_UNVERIFIED','Chưa xác minh được giảng viên đang giữ tệp đã nộp.',403);
      if(await google.learnerCanRead?.(documentId,studentEmail)!==true)
        fail('CLASSROOM_SUBMITTED_LEARNER_ACCESS_MISSING','Tài khoản được giao bài chưa còn quyền đọc Docs.',403);
    };
    const ids=reopening?[documentId]:attachments.filter(id=>!templates.includes(id));
    const chosen=await selectDocument(ids,assignmentCode,verifyFile);
    if(chosen.file.id!==documentId)
      fail('CLASSROOM_COPY_OWNER_CHANGED','Chủ Google Drive chưa khớp học viên Classroom.');
    const fragments=chosen.region.fragments;
    const ctaUrl=fragments.length&&fragments.every(f=>f.url&&f.url===fragments[0].url)?fragments[0].url:null;
    if(reopening && (!ctaUrl||issuedCopy.ctaUrl!==ctaUrl||issuedCopy.tabId!==chosen.region.tabId))
      fail('CLASSROOM_SUBMITTED_LINK_UNVERIFIED','Link Speaking đã xác nhận không còn khớp tài liệu.',403);
    if (!chosen.region.revision)
      fail('CLASSROOM_CTA_REVISION_REQUIRED', 'Chưa xác minh được revision hiện hành của Docs.', 403);
    return { courseId, courseWorkId, assignmentCode, documentId, submissionId: submitted, googleUserId,
      className: course.name, studentName: student.profile.name.fullName, studentEmail:student.profile.emailAddress,ctaUrl,erpIdentity,
      tabId: chosen.region.tabId, revisionId: chosen.region.revision,
      ...(includeDocument?{document:chosen.document}:{}) };
  }

  async function inspectTeachingScope(input) {
    const {course,work,mapping}=await coursework(input);
    await selectDocument(materialIds(work),input.assignmentCode);
    return {className:course.name,title:work.title,mapping};
  }

  async function verifyClassroomTeacher(courseId,email) {
    if(!isId(courseId,googleId)||!hasEmail(email))return false;
    try {
      const teacher=await google.teacherByAccount(courseId,email);
      return teacher?.courseId===courseId && isId(teacher.userId,googleId) &&
        teacher.profile?.id===teacher.userId && teacher.profile?.emailAddress?.toLowerCase()===email.toLowerCase();
    } catch(error) {
      if(error.code==='CLASSROOM_SOURCE_FORBIDDEN')return false;
      throw error;
    }
  }

  return { inspect, verifyCopy, inspectTeachingScope, verifyClassroomTeacher };
}

// Retry the entire source check with one account. Never join evidence from two grants.
export function withSpeakingClassroomReadFallback(primary, fallback, log = () => {}) {
  if (!fallback) return primary;
  const accessErrors = new Set(['CLASSROOM_SOURCE_FORBIDDEN','DOC_READ_FORBIDDEN',
    'DOC_READ_NOT_FOUND','CLASSROOM_CTA_REVISION_REQUIRED']);
  function report(operation,target) {
    log({event:'speaking_classroom_source_fallback',operation,courseId:target.courseId,
      courseWorkId:target.courseWorkId,assignmentCode:target.assignmentCode});
  }
  function verified(operation) {
    return async (...args) => {
      try {
        return await primary[operation](...args);
      } catch (error) {
        if (!accessErrors.has(error.code)) throw error;
        report(operation,args[0]);
        return fallback[operation](...args);
      }
    };
  }
  return {
    inspect:verified('inspect'),
    verifyCopy:verified('verifyCopy'),
    inspectTeachingScope:verified('inspectTeachingScope'),
    async verifyClassroomTeacher(courseId,email) {
      if (await primary.verifyClassroomTeacher(courseId,email)) return true;
      report('verifyClassroomTeacher',{courseId});
      return fallback.verifyClassroomTeacher(courseId,email);
    },
  };
}

function observeBinding(assignment, input) {
  if (!assignment || assignment.courseId !== input.courseId || assignment.courseWorkId !== input.courseWorkId
     || assignment.assignmentCode !== input.assignmentCode)
    fail('CLASSROOM_ASSIGNMENT_MISMATCH', 'Chưa xác minh được đăng ký Speaking cho đúng bài Classroom.');
}
