import {createHash} from 'node:crypto';
import {sha256,stableStringify} from './learning-domain.js';
import {buildTeacherClassAccessPredicate} from './teacher-class-access-sql.js';
import {withTransaction} from './db.js';
import {catalogVisible,lockCatalog} from './learning-catalog-archive.js';
import {copyAuthoringPayload,validateAuthoringPayload,FormAuthoringError} from './learning-form-authoring.js';

const fail=(code,message,status)=>new FormAuthoringError(code,message,[],status);
const fold=text=>String(text||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/đ/gu,'d');
const iso=value=>new Date(value).toISOString();

const ownerClassAccess=buildTeacherClassAccessPredicate({
  reviewerEmailSql:'d.owner_email',classIdSql:'d.erp_course_class_id'
});
const catalog=`WITH alternatives AS (
  SELECT 'draft' AS kind,d.id,d.owner_email,coalesce(r.worksheet_id,d.id) AS worksheet_id,d.id AS source_draft_id,
    d.revision,d.status,d.updated_at,d.public_definition,d.private_definition,d.content_hash,
    d.erp_course_class_id,copy.course_code AS library_course,
    shared.public_definition->>'courseCode' AS shared_course,
    source.course_code AS assignment_course,published.course_code AS publication_course,1 AS priority
  FROM learning.form_draft d
  LEFT JOIN learning.form_worksheet_revision r ON r.draft_id=d.id
  LEFT JOIN learning.form_worksheet w ON w.id=r.worksheet_id AND lower(w.owner_email)=lower(d.owner_email)
  LEFT JOIN learning.form_library_entry copy ON copy.id=d.copied_library_entry_id
  LEFT JOIN learning.form_draft shared ON shared.id=d.copied_shared_draft_id
  LEFT JOIN learning.form_assignment source ON source.id=d.source_assignment_id
  LEFT JOIN learning.form_assignment published ON published.id=d.published_assignment_id
  WHERE (d.draft_scope='personal' OR (d.draft_scope='class' AND EXISTS (
    SELECT 1 FROM mapping.classroom_course_mapping class
    WHERE class.erp_course_class_id=d.erp_course_class_id AND (
      ${ownerClassAccess} OR EXISTS (
        SELECT 1 FROM learning.progress_log_admin admin
        WHERE admin.reviewer_email=d.owner_email AND admin.status='active'
      )
    )
  ))) AND (r.worksheet_id IS NULL OR w.current_draft_id=d.id)
  UNION ALL
  SELECT 'entry',e.id,e.owner_email,coalesce(r.worksheet_id,e.source_draft_id,e.id),e.source_draft_id,
    e.source_revision,'published',e.created_at,e.public_definition,e.private_definition,e.content_hash,
    d.erp_course_class_id,e.course_code,NULL,source.course_code,published.course_code,2
  FROM learning.form_library_entry e
  LEFT JOIN learning.form_draft d ON d.id=e.source_draft_id AND lower(d.owner_email)=lower(e.owner_email)
  LEFT JOIN learning.form_worksheet_revision r ON r.draft_id=d.id
  LEFT JOIN learning.form_assignment source ON source.id=d.source_assignment_id
  LEFT JOIN learning.form_assignment published ON published.id=d.published_assignment_id
  WHERE e.sharing_scope='personal' AND coalesce(d.draft_scope,'personal')<>'izone'
), heads AS (
  SELECT DISTINCT ON (lower(owner_email),worksheet_id) *
  FROM alternatives ORDER BY lower(owner_email),worksheet_id,priority,updated_at DESC,id DESC
), scoped AS (
  SELECT h.*,resolved.course,md5(lower(h.owner_email)) AS owner_id,
    coalesce(nullif(btrim(account.display_name),''),'Giảng viên') AS owner_name
  FROM heads h
  LEFT JOIN mapping.reviewer_account account ON account.email=h.owner_email
  CROSS JOIN LATERAL (
    SELECT min(code) AS course,count(DISTINCT code) AS sources FROM (
      SELECT nullif(btrim(key),'') AS code
      FROM unnest(ARRAY[h.public_definition->>'courseCode',h.library_course,h.shared_course,
        h.assignment_course,h.publication_course]) AS known(key)
      UNION ALL
      SELECT DISTINCT nullif(btrim(a.course_code),'') FROM learning.form_assignment a
      WHERE a.erp_course_class_id=h.erp_course_class_id AND a.status IN ('published','closed')
    ) codes
  ) resolved
  WHERE resolved.sources=1 AND resolved.course IN ('56','67')
    AND ${catalogVisible('h.source_draft_id','h.owner_email')}
)`;

const version=row=>createHash('sha256').update(JSON.stringify([
  row.kind,row.id,row.revision,row.content_hash,row.course
])).digest('hex');
const metadata=row=>({
  id:row.kind+':'+row.id,courseCode:row.course,title:row.public_definition.title,
  teacher:{id:row.owner_id,name:row.owner_name},revision:Number(row.revision),status:row.status,
  updatedAt:iso(row.updated_at),itemCount:row.public_definition.blocks.reduce((n,block)=>n+block.items.length,0)
});

export function createLearningPeerLibrary({pool,allowedEmails=process.env.LEARNING_PEER_LIBRARY_EMAILS||''}){
  const allowed=new Set(allowedEmails.split(',').map(email=>email.trim().toLowerCase()).filter(Boolean));
  async function canAccess(reviewer,database=pool){
    if(!allowed.has(reviewer?.email?.toLowerCase()))return false;
    const {rows:[active]}=await database.query(`SELECT EXISTS (
      SELECT 1 FROM mapping.reviewer_account WHERE email=$1 AND status='active'
    ) AS allowed`,[reviewer.email]);
    return active.allowed;
  }
  async function authorize(reviewer,database){
    if(!await canAccess(reviewer,database))
      throw fail('PEER_LIBRARY_ACCESS_DENIED','Bạn chưa được cấp quyền mở Kho giảng viên.',403);
  }
  async function find(database,kind,id){
    const {rows:[row]}=await database.query(catalog+` SELECT * FROM scoped WHERE kind=$1 AND id=$2::uuid`,[kind,id]);
    if(!row)throw fail('PEER_LIBRARY_NOT_FOUND','Không tìm thấy bài trong Kho giảng viên.',404);
    return row;
  }
  return {
    canAccess,
    async list({reviewer,courseCode=null,ownerId=null,query='',offset=0,limit=30}){
      await authorize(reviewer);
      const converted='àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ';
      const plain=fold(converted);
      const {rows:[result]}=await pool.query(catalog+`,
        normalized AS (SELECT scoped.*,labels.stripped_title FROM scoped
          CROSS JOIN LATERAL (SELECT regexp_replace(translate(lower(normalize(public_definition->>'title')),$3,$4),'[[:space:]]+',' ','g') AS stripped_title) labels),
        filtered AS (SELECT * FROM normalized WHERE ($1::text IS NULL OR owner_id=$1)
          AND strpos(stripped_title,$2)>0),
        paged AS (SELECT * FROM filtered WHERE ($5::text IS NULL OR course=$5)
          ORDER BY updated_at DESC,id DESC,kind LIMIT $7 OFFSET $6)
        SELECT (SELECT count(*)::integer FROM filtered) AS total,
          (SELECT count(*)::integer FROM scoped) AS available,
          (SELECT count(*)::integer FROM filtered WHERE course='56') AS k56,
          (SELECT count(*)::integer FROM filtered WHERE course='67') AS k67,
          (SELECT coalesce(jsonb_agg(to_jsonb(people) ORDER BY people.name,people.id),'[]'::jsonb)
           FROM (SELECT DISTINCT owner_id AS id,owner_name AS name FROM scoped) people) AS teachers,
          (SELECT coalesce(jsonb_agg(to_jsonb(paged)-'private_definition' ORDER BY updated_at DESC,id DESC,kind),'[]'::jsonb) FROM paged) AS entries`,
        [ownerId,fold(query.trim().replace(/\s+/gu,' ')),converted,plain,courseCode,offset,limit+1]);
      return {entries:result.entries.slice(0,limit).map(metadata),teachers:result.teachers,available:result.available,
        counts:{all:result.total,'56':result.k56,'67':result.k67},
        nextOffset:result.entries.length>limit?offset+limit:null};
    },
    async detail({reviewer,kind,id}){
      await authorize(reviewer);
      const row=await find(pool,kind,id);
      return {...metadata(row),version:version(row),definition:row.public_definition};
    },
    async copy({reviewer,kind,id,operationId,expectedVersion,title}){
      return withTransaction(pool,async database=>{
        await authorize(reviewer,database);
        await lockCatalog(database);
        const {rows:[prior]}=await database.query(`SELECT c.*,d.owner_email FROM learning.form_peer_copy c
          JOIN learning.form_draft d ON d.id=c.draft_id WHERE c.operation_id=$1`,[operationId]);
        if(prior){
          if(prior.owner_email.toLowerCase()!==reviewer.email.toLowerCase()||prior.source_kind!==kind
            ||prior.source_id!==id||prior.source_version!==expectedVersion||prior.copy_title!==title)
            throw fail('PEER_LIBRARY_OPERATION_CONFLICT','Mã sao chép đã dùng cho yêu cầu khác.',409);
          return {draftId:prior.draft_id,courseCode:prior.course_code,replayed:true};
        }
        if(kind==='draft')await database.query('SELECT id FROM learning.form_draft WHERE id=$1 FOR SHARE',[id]);
        const row=await find(database,kind,id);
        if(version(row)!==expectedVersion)
          throw fail('PEER_LIBRARY_STALE','Bài gốc đã đổi. Hãy mở lại bài trước khi sao chép.',409);
        if(sha256(stableStringify({definition:row.public_definition,gradingKey:row.private_definition}))!==row.content_hash)
          throw fail('PEER_LIBRARY_CONTENT_MISMATCH','Nội dung bài gốc chưa khớp phiên bản.',409);
        const payload=copyAuthoringPayload({definition:row.public_definition,gradingKey:row.private_definition});
        payload.definition.title=title;
        payload.definition.courseCode=row.course;
        const checked=validateAuthoringPayload({...payload,allowIncomplete:true});
        const {rows:[draft]}=await database.query(`INSERT INTO learning.form_draft
          (create_operation_id,owner_email,draft_scope,public_definition,private_definition,content_hash)
          VALUES ($1,$2,'personal',$3,$4,$5) ON CONFLICT (create_operation_id) DO NOTHING RETURNING id`,
          [operationId,reviewer.email,JSON.stringify(checked.definition),JSON.stringify(checked.gradingKey),checked.contentHash]);
        if(!draft)throw fail('PEER_LIBRARY_OPERATION_CONFLICT','Mã sao chép đã dùng cho yêu cầu khác.',409);
        await database.query('INSERT INTO learning.form_worksheet(id,owner_email,current_draft_id) VALUES($1,$2,$1)',[draft.id,reviewer.email]);
        await database.query('INSERT INTO learning.form_worksheet_revision(draft_id,worksheet_id) VALUES($1,$1)',[draft.id]);
        await database.query(`INSERT INTO learning.form_peer_copy
          (operation_id,draft_id,source_kind,source_id,source_owner_email,source_revision,source_version,course_code,copy_title)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [operationId,draft.id,kind,id,row.owner_email,row.revision,expectedVersion,row.course,title]);
        return {draftId:draft.id,courseCode:row.course,replayed:false};
      });
    }
  };
}
