// Personal snapshots leave the owner's workspace only on an explicit request.
// Copies receive fresh question identifiers. A proposal is never a catalog item.
import {randomUUID} from 'node:crypto';
import {withTransaction} from './db.js';
import {lockCatalog,assertCatalogSource} from './learning-catalog-archive.js';
import {sharedCourseCapabilities} from './learning-shared-course-policy.js';
import {FormAuthoringError,validateAuthoringPayload,copyAuthoringPayload} from './learning-form-authoring.js';
const fail=(message,status=409)=>new FormAuthoringError('EXCHANGE_INVALID',message,[],status);
async function active(db,email){
 const r=await db.query("SELECT 1 FROM mapping.reviewer_account WHERE lower(email)=lower($1) AND status='active'",[email]);
 if(r.rowCount!==1)throw fail('Kiểm tra lại tài khoản giảng viên đang hoạt động.',403);
}
export function formExchange(pool){
 return {
  send({id,sourceId,revision,hash,recipient},reviewer){
   const sender=reviewer.email.toLowerCase(),to=recipient?.trim().toLowerCase()||null;
   return withTransaction(pool,async db=>{
    await lockCatalog(db);
    await active(db,sender);
    if(to===sender)throw fail('Chọn tài khoản của đồng nghiệp.');
    if(to)await active(db,to);
    const {rows:[d]}=await db.query("SELECT * FROM learning.form_draft WHERE id=$1 AND lower(owner_email)=$2 AND draft_scope='personal' FOR UPDATE",[sourceId,sender]);
    if(!d)throw fail('Không tìm thấy bài cá nhân của bạn.',404);
    await assertCatalogSource(db,d.id,sender,'personal');
    if(Number(d.revision)!==revision||d.content_hash!==hash)throw fail('Bài đã thay đổi. Hãy mở lại trước khi gửi.');
    const course=d.public_definition.courseCode;
    if(!['56','67'].includes(course))throw fail('Chọn đúng khóa của bài trước khi gửi.');
    validateAuthoringPayload({definition:d.public_definition,gradingKey:d.private_definition,requireAnswers:true});
    const args=[id,d.id,revision,hash,sender,to,course,d.public_definition,d.private_definition];
    await db.query(`INSERT INTO learning.form_exchange(id,source_id,source_revision,source_hash,sender,recipient,course,definition,grading_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,args);
    const {rows:[saved]}=await db.query(`SELECT id,decision FROM learning.form_exchange WHERE source_id=$1 AND source_revision=$2
      AND source_hash=$3 AND sender=$4 AND recipient IS NOT DISTINCT FROM $5::text AND (id=$6 OR decision IS DISTINCT FROM 'returned')
      ORDER BY (id=$6) DESC LIMIT 1`,[d.id,revision,hash,sender,to,id]);
    if(!saved)throw fail('Không xác nhận được bản gửi. Kiểm tra danh sách đã gửi.');
    return saved;
   });
  },
  async list(reviewer){
   const me=reviewer.email.toLowerCase();
   await active(pool,me);
   const {reviewCourses}=await sharedCourseCapabilities(pool,me);
   return (await pool.query(`SELECT e.id,e.sender,e.recipient,e.course,e.definition->>'title' AS title,e.source_revision AS revision,
     e.decision,e.reason,e.created_at,e.decided_at,e.decided_by,e.sender=$1 AS mine,
     CASE WHEN e.sender=$1 THEN e.source_id ELSE NULL END AS original,
     CASE WHEN e.decided_by=$1 THEN e.result_id ELSE NULL END AS result,
     EXISTS(SELECT 1 FROM learning.form_publication p WHERE p.source_draft_id=e.result_id) AS published
     FROM learning.form_exchange e WHERE e.sender=$1 OR e.recipient=$1 OR (e.recipient IS NULL AND e.course=ANY($2::text[]))
     ORDER BY e.created_at DESC LIMIT 100`,[me,reviewCourses])).rows;
  },
  decide({id,action,reason},reviewer){
   const me=reviewer.email.toLowerCase();
   return withTransaction(pool,async db=>{
    await lockCatalog(db);await active(db,me);
    const {rows:[item]}=await db.query('SELECT * FROM learning.form_exchange WHERE id=$1 FOR UPDATE',[id]);
    if(!item||item.sender===me)throw fail('Bạn không thể xử lý đề xuất này.',403);
    const personal=Boolean(item.recipient);
    if(personal?item.recipient!==me:!(await sharedCourseCapabilities(db,me)).reviewCourses.includes(item.course))
      throw fail('Bạn chưa có quyền xem bản này.',403);
    if(action==='view')return {definition:item.definition,gradingKey:item.grading_key};
    if(item.decision){
      if(item.decided_by===me&&item.decision===action)return {draftId:item.result_id};
      throw fail('Bản này đã được xử lý. Tải lại danh sách.');
    }
    if(personal!==(action==='copied')||action==='returned'&&!reason?.trim())throw fail('Kiểm tra thao tác và lý do trả lại.');
    let draftId=null;
    if(action!=='returned'){
      const checked=validateAuthoringPayload({definition:item.definition,gradingKey:item.grading_key,requireAnswers:true});
      if(checked.contentHash!==item.source_hash||checked.definition.courseCode!==item.course)throw fail('Nội dung đã khác bản gửi.');
      const copy=copyAuthoringPayload(checked);
      const r=await db.query(`INSERT INTO learning.form_draft(create_operation_id,owner_email,draft_scope,public_definition,private_definition,content_hash)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[randomUUID(),me,personal?'personal':'izone',copy.definition,copy.gradingKey,copy.contentHash]);
      draftId=r.rows[0].id;
    }
    await db.query('UPDATE learning.form_exchange SET decision=$2,reason=$3,decided_by=$4,decided_at=now(),result_id=$5 WHERE id=$1',
      [id,action,action==='returned'?reason.trim():null,me,draftId]);
    return {draftId};
   });
  }
 };
}
