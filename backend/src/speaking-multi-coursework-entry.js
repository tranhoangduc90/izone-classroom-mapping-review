import { createHash, createHmac, randomUUID } from 'node:crypto';
import { SpeakingHomeworkError } from './speaking-homework.js';
import { speakingStatusScope } from './speaking-independent-status.js';
import { findSpeakingCta } from './speaking-classroom-copies.js';

const error=(code,message)=>{throw new SpeakingHomeworkError(code,message);};
const denied=()=>error('DOCUMENT_PROFILE_MISMATCH','Hãy mở đúng bản Homework của mình và xác nhận đúng tên.');
const conflict=()=>error('SOURCE_CONFLICT','Bài này cần giảng viên đối soát trước khi mở.');

const entryLabel='NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING';

export function multiSpeakingEntryRuns(document,tabId,assignmentCode) {
  const {table}=speakingStatusScope(document,tabId,assignmentCode);
  const candidates=[];
  function scan(value) {
    if(value?.paragraph) {
      const runs=(value.paragraph.elements||[]).filter(item=>item.textRun);
      const text=runs.map(item=>item.textRun.content||'').join('').trim().replace(/\s+/gu,' ');
      if(text.toUpperCase()===entryLabel) candidates.push(runs.filter(item=>item.textRun.content.trim()));
    } else if(value && typeof value==='object') {
      for(const child of Object.values(value)) scan(child);
    }
  }
  scan(table);
  if(candidates.length!==1 || !candidates[0].length) conflict();
  return candidates[0];
}

function requireLiveCard(document,row) {
  if (document.documentId!==row.document_id) denied();
  const {table}=speakingStatusScope(document,row.tab_id,row.assignment_code);
  const button=findSpeakingCta(document,{table,tabId:row.tab_id},row.assignment_code);
  if(!button?.fragments.length||!button.fragments.every(fragment=>fragment.url===row.entry_url)) conflict();
}

export function createMultiCourseworkEntry({pool,source,gateway,accessSecret,withTransaction}) {
  const mint=u=>createHmac('sha256',accessSecret).update(`${u.id}:${u.identity_ref}`).digest('base64url');
  async function scope(input) {
    const {rows:[row]}=await pool.query(`SELECT * FROM speaking_independent.multi_coursework_copy
      WHERE document_id=$1 AND assignment_code=$2 AND verified_at IS NOT NULL`,[input.documentId,input.assignmentCode]);
    if(!row) return null;
    if(input.classCode && input.classCode!==row.class_code) denied();
    return row;
  }

  async function member(row) {
    const c=await source.context({assignmentCode:row.assignment_code,classCode:row.class_code,studentRef:row.student_ref});
    if(c.member?.student_ref!==row.student_ref || String(c.member.google_user_id)!==row.google_user_id
      || c.scope?.course_id!==row.course_id || String(c.scope?.class_id)!==String(row.class_id)) denied();
    return c;
  }

  async function currentUnit(db,row,lock=false) {
    const {rows}=await db.query(`SELECT u.*,p.identity_ref,p.student_ref,p.class_id,p.course_id
      FROM speaking_independent.document_binding d JOIN speaking_independent.work_unit u ON u.id=d.work_unit_id
      JOIN speaking_independent.profile p ON p.id=u.profile_id
      WHERE d.document_id=$1 AND d.tab_id=$2 AND d.assignment_code=$3${lock?' FOR UPDATE OF u,p':''}`,
    [row.document_id,row.tab_id,row.assignment_code]);
    if(rows.length>1) conflict();
    const u=rows[0];
    if(u && (u.revoked_at || u.student_ref!==row.student_ref || u.document_id!==row.document_id || u.tab_id!==row.tab_id
      || u.assignment_code!==row.assignment_code || u.course_id!==row.course_id || String(u.class_id)!==String(row.class_id)
      || u.template_digest!==row.template_digest)) conflict();
    return u;
  }

  async function open(input) {
    const row=await scope(input);
    if(!row) return null;
    const c=await member(row);
    const document=await gateway.get(row.document_id);
    requireLiveCard(document,row);
    const u=await currentUnit(pool,row);
    if(!u && c.template.digest!==row.template_digest) conflict();
    return {...(u?.template || c.template),classCode:row.class_code,intakeMode:'linked',
      assignmentStatus:u?'open':c.template.assignmentStatus||'open',documentReadOnly:!document.revisionId,
      students:[{student_ref:row.student_ref,name:c.member.name}],selectedStudentRef:row.student_ref};
  }

  async function start(input) {
    const row=await scope(input);
    if(!row) return null;
    if(input.studentRef!==row.student_ref || input.selfMatchToken) denied();
    const c=await member(row);
    const document=await gateway.get(row.document_id);
    requireLiveCard(document,row);
    return withTransaction(pool,async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`member:${row.class_id}:${row.student_ref}`]);
      // Recheck the verified copy without requesting write privileges on its registry.
      const {rows:[confirmed]}=await db.query(`SELECT * FROM speaking_independent.multi_coursework_copy
        WHERE document_id=$1 AND assignment_code=$2 AND verified_at IS NOT NULL`,[row.document_id,row.assignment_code]);
      if(!confirmed || confirmed.student_ref!==row.student_ref || confirmed.entry_url!==row.entry_url
        || confirmed.submission_id!==row.submission_id || confirmed.template_digest!==row.template_digest) conflict();
      let u=await currentUnit(db,row,true);
      if(!u) {
        if(!document.revisionId || c.template.digest!==row.template_digest
          || (c.template.assignmentStatus && c.template.assignmentStatus!=='open')) conflict();
        const key=`member:${row.class_id}:${row.student_ref}`;
        const {rows:[person]}=await db.query(`INSERT INTO speaking_independent.profile
          (identity_ref,profile_key,kind,class_id,class_code,student_ref,student_name,course_id)
          VALUES($1,$2,'member',$3,$4,$1,$5,$6) ON CONFLICT(profile_key) DO UPDATE SET profile_key=EXCLUDED.profile_key RETURNING *`,
        [row.student_ref,key,row.class_id,row.class_code,c.member.name,row.course_id]);
        if(person.student_ref!==row.student_ref || person.course_id!==row.course_id || String(person.class_id)!==String(row.class_id)) conflict();
        const {rows:existing}=await db.query(`SELECT id FROM speaking_independent.work_unit
          WHERE profile_id=$1 AND assignment_code=$2 AND revoked_at IS NULL FOR UPDATE`,[person.id,row.assignment_code]);
        // Existing work is attached by the audited recovery, never silently replaced at entry.
        if(existing.length) conflict();
        const id=randomUUID(), tokenHash=createHash('sha256').update(mint({id,identity_ref:person.identity_ref})).digest('hex');
        const {rows:[created]}=await db.query(`INSERT INTO speaking_independent.work_unit
          (id,profile_id,assignment_code,context_key,template,template_digest,document_id,tab_id,document_revision,origin,token_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'document',$10) RETURNING *`,[id,person.id,row.assignment_code,
         'web',JSON.stringify(c.template),row.template_digest,row.document_id,row.tab_id,document.revisionId,tokenHash]);
        await db.query(`INSERT INTO speaking_independent.document_binding
          (document_id,tab_id,assignment_code,work_unit_id,verified_revision,template_digest) VALUES($1,$2,$3,$4,$5,$6)`,
        [row.document_id,row.tab_id,row.assignment_code,created.id,document.revisionId,row.template_digest]);
        u={...created,identity_ref:person.identity_ref};
      }
      return {accessToken:mint(u),studentRef:row.student_ref,classCode:row.class_code,documentId:row.document_id,workUnitId:u.id};
    });
  }

  return {open,start};
}
