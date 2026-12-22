import {unsafeExact} from './learning-ai-source.js';
// Only store field fingerprints. Public question family IDs survive personal copies.
import {sha256,stableStringify} from './learning-domain.js';
import {FormAuthoringError} from './learning-form-authoring.js';
const items=d=>d.blocks.flatMap(b=>b.items);
const digest=value=>sha256(stableStringify(value??null));
function shape(item,key){
  const id=item.itemVersionId;
  return {skill:digest(item.skillCodes),structure:digest(item.interactionConfig),prompt:digest([item.prompt,item.helpText]),options:digest(item.options.map(o=>o.label)),
    answer:digest([key.items[id]??null,key.referenceAnswers?.[id]??null,key.referenceAnswersBySlot?.[id]??null]),
    grading:digest([item.graderType,item.maxScore,item.kind??null])};
}
async function enabled(db){
  return (await db.query("SELECT to_regclass('learning.ai_import_origin') IS NOT NULL AS ready")).rows[0].ready;
}
export async function recordPreview(db,draft,preview){
  if(!await enabled(db))return;
  const before=new Set(items(draft.public_definition).map(i=>i.itemFamilyId));
  const fresh=items(preview.payload.definition).filter(i=>!before.has(i.itemFamilyId));
  if(!fresh.length)return;
  await db.query(`INSERT INTO learning.ai_import_origin(family,draft_id,actor,request_id,initial_shape)
    SELECT family,$1,$2,$3,shape FROM jsonb_to_recordset($4::jsonb) AS incoming(family uuid,shape jsonb)`,
    [draft.id,draft.owner_email,preview.requestId,JSON.stringify(fresh.map(i=>({family:i.itemFamilyId,shape:shape(i,preview.payload.gradingKey)})))]);
}
export async function recordApplied(db,draft,operation){
  if(!operation||!await enabled(db))return;
  await db.query(`UPDATE learning.ai_import_origin SET applied_at=now()
    WHERE draft_id=$1 AND request_id=$2 AND family=ANY($3::uuid[]) AND applied_at IS NULL`,
    [draft.id,operation,items(draft.public_definition).map(i=>i.itemFamilyId)]);
}
export async function aiReview(db,source,reviewer,{check=false,confirmedHash}={}){
  const hash=source.content_hash,actor=reviewer.email.toLowerCase();
  const result={required:false,hash};
  if(!await enabled(db))return result;
  const current=items(source.public_definition),families=current.map(i=>i.itemFamilyId);
  const {rows}=await db.query(`SELECT family,initial_shape,request_id FROM learning.ai_import_origin
    WHERE family=ANY($1::uuid[]) OR (draft_id=$2 AND applied_at IS NOT NULL)`,[families,source.source_draft_id||source.id]);
  const original=new Map(rows.map(r=>[r.family,r.initial_shape]));
  const imported=current.filter(q=>original.has(q.itemFamilyId));
  if(!imported.length)return result;
  const unsafe=imported.find(i=>unsafeExact(i,source.private_definition));
  if(unsafe)throw new FormAuthoringError('AI_OPEN_EXACT','Câu '+unsafe.position+' có dấu hiệu là câu mở. Chuyển sang không tính điểm và tách đáp án tham khảo trước khi giao.',[],422);
  if((await db.query('SELECT 1 FROM learning.ai_import_confirmation WHERE actor=$1 AND content_hash=$2',[actor,hash])).rowCount)return result;
  if(check)return {required:true,hash,positions:imported.map(q=>q.position)};
  if(hash!==confirmedHash)throw new FormAuthoringError('AI_CONFIRM_REQUIRED','Hãy mở lại Giao bài và xác nhận các câu nhập bằng AI trên đúng phiên bản.',[],409);
  const changes=imported.map(i=>{
    const old=original.get(i.itemFamilyId),next=shape(i,source.private_definition);
    return Object.keys(next).filter(k=>k in old&&old[k]!==next[k]);
  });
  const summary={requests:[...new Set(rows.map(r=>r.request_id))],families:imported.map(i=>i.itemFamilyId),
    outsideImport:current.length-imported.length,total:changes.length,unchanged:changes.filter(c=>!c.length).length,
    deleted:rows.filter(r=>!families.includes(r.family)).length};
  for(const name of ['prompt','options','answer','grading','skill','structure'])summary[name]=changes.filter(c=>c.includes(name)).length;
  await db.query('INSERT INTO learning.ai_import_confirmation(actor,content_hash,summary) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[actor,hash,summary]);
  return result;
}
