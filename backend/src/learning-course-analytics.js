// Only the two class overview projections use this reader. Never send draft text,
// answer keys, unrelated final responses or private comments as part of an overview.
import {isConditionallyVisible} from './learning-domain.js';
import {buildQuestionAnalytics,fetchClassQuestionAnalyticsSql} from './learning-question-analytics.js';

const definitionsSql=`SELECT a.id::text AS id,a.session_number,a.title,
    a.form_version_id::text AS version_id,v.public_definition,t.portal_session_id::text AS portal_id
  FROM learning.form_assignment a JOIN learning.form_version v ON v.id=a.form_version_id
  LEFT JOIN learning.form_assignment_portal_target t ON t.assignment_id=a.id
  WHERE a.erp_course_class_id=$1::bigint AND a.status IN ('published','closed')
    AND a.course_code IS DISTINCT FROM 'DEMO-56' AND a.course_code IS DISTINCT FROM 'DEMO-67'
  ORDER BY a.created_at DESC,a.id DESC`;

const skillsSql=`SELECT a.id::text AS "assignmentId",a.form_version_id::text AS "versionId",
    st.student_ref::text AS "studentRef",s.id::text AS "submissionId",s.response_payload AS responses,
    fb.note_text AS feedback
  FROM learning.assignment_student_status st
  JOIN learning.form_assignment a ON a.id=st.assignment_id
  LEFT JOIN learning.submission s ON s.id=st.submission_id AND s.assignment_id=a.id
    AND s.student_ref=st.student_ref AND s.form_version_id=a.form_version_id
  LEFT JOIN LATERAL (
    SELECT f.note_text FROM learning.teacher_session_feedback f
    WHERE f.assignment_id=a.id AND f.student_ref=st.student_ref AND f.skill_code='speaking'
    ORDER BY f.revision DESC LIMIT 1
  ) fb ON true
  WHERE a.id=ANY($1::uuid[]) AND a.erp_course_class_id=$2::bigint AND a.status IN ('published','closed')
  ORDER BY a.id,st.student_name_snapshot,st.student_ref`;

function questions(form,students){
  // Keep grading and condition semantics shared with single-worksheet analytics.
  const analytics=buildQuestionAnalytics({assignmentId:form.id,definition:form.public_definition,students});
  const items=analytics.items.map(({itemVersionId,position,prompt,objective,counts,errorRate,students:results})=>({
    itemVersionId,position,prompt,objective,counts,errorRate,
    students:results.map(({studentRef,name,discriminator,verdict})=>({studentRef,name,discriminator,verdict}))
  }));
  return {id:form.id,title:form.title,sessionNumber:Number(form.session_number),analytics:{assignmentId:form.id,items}};
}

function skillForm(form,students,notes,bindings){
  const sessionNumber=Number(form.session_number);
  const conflict=form.portal_id&&bindings.some(row=>Number(row.session_number)===sessionNumber&&row.portal_session_id!==form.portal_id);
  const items=form.public_definition.blocks.flatMap(block=>block.items).filter(item=>
    item.interactionType==='number_score'||item.graderType==='none'&&item.skillCodes?.includes('speaking')&&item.options?.length);
  const definition={blocks:[{items:items.map(({itemVersionId,skillCodes,interactionType,graderType,options})=>({
    itemVersionId,skillCodes,interactionType,graderType,options:options?.map(({id,label})=>({id,label}))
  }))}]};
  const roster=students.map(({studentRef,submissionId,feedback,responses})=>{
    const note=!conflict&&notes.get(studentRef+':'+sessionNumber);
    const published=note?note.visibility==='visible'?note.noteText:'':feedback;
    const finalResponses={};
    if(submissionId)for(const item of items){
      if(!isConditionallyVisible(item,responses||{}))continue;
      const value=responses?.[item.itemVersionId];
      if(item.interactionType==='number_score'){
        if(value&&typeof value==='object')finalResponses[item.itemVersionId]={correct:value.correct,total:value.total};
      }else{
        const selected=Array.isArray(value)?value:[value];
        finalResponses[item.itemVersionId]=item.options.filter(option=>selected.includes(option.id)).map(option=>option.id);
      }
    }
    return {studentRef,submissionId,finalResponses,...(published?{sessionComment:{visibility:'visible',noteText:published}}:{})};
  });
  return {assignmentId:form.id,sessionNumber,definition,students:roster};
}

// Each caller has already passed the same reviewer and class checks as the overview.
// Keep all SQL set-based, with a constant query count for 1 or 20 forms.
export async function readCourseAnalytics({pool,classId,view,readNotes,readBindings}){
  const {rows:forms}=await pool.query(definitionsSql,[classId]);
  if(!forms.length)return {classId,view,forms:[]};
  const skills=view==='skills';
  const [result,feedback,bindings]=await Promise.all([
    pool.query(skills?skillsSql:fetchClassQuestionAnalyticsSql,[forms.map(row=>row.id),classId]),
    skills&&readNotes?readNotes():[],skills&&readBindings&&forms.some(row=>row.portal_id)?readBindings():[]
  ]);
  const notes=new Map(feedback.map(note=>[note.studentRef+':'+note.sessionNumber,note]));
  const buckets=new Map(forms.map(form=>[form.id,{form,students:[]}]));
  for(const row of result.rows){
    const bucket=buckets.get(row.assignmentId);
    if(!bucket||row.versionId!==bucket.form.version_id)throw Error('CLASS_ANALYTICS_VERSION_CHANGED');
    bucket.students.push(row);
  }
  return {classId,view,forms:[...buckets.values()].map(({form,students})=>
    skills?skillForm(form,students,notes,bindings):questions(form,students))};
}
