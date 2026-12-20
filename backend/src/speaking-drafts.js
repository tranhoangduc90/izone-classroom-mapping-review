import {z} from 'zod';

export function mountDrafts(router, identity, service, pool, schema){
 if(!['speaking_homework','speaking_independent'].includes(schema))throw Error('draft schema');
 const table=schema+'.chat_draft';
 const key=identity.extend({slot:z.string().regex(/^(?:[a-z][a-z0-9_]{0,64}|(?:practice-[12]|extra):[A-Za-z0-9_.-]{1,128})$/)}).strict();
 const write=key.extend({version:z.number().int().min(0),saved:z.number().int().min(0).max(2),
   links:z.array(z.string().regex(/^https:\/\/chatgpt\.com\/share\/[a-zA-Z0-9-]{16,120}$/)).max(3)
 }).strict().refine(d=>d.saved<=d.links.length&&new Set(d.links).size===d.links.length);
 router.post('/drafts',async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  const parsed=z.union([key,write]).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({ok:false,message:'Kiểm tra lại phiên và từng link chia sẻ.'});
  const {slot,links,saved,version,...who}=parsed.data;
  const start=Date.now();
  res.once('finish',()=>console.info(JSON.stringify({event:'speaking_draft',schema,action:links?'save':'restore',count:links?.length,status:res.statusCode,ms:Date.now()-start})));
  try{
   const part=await service.open(who);
   const scope=part.workUnitId||part.assignment?.documentId||part.assignment?.id;
   if(!scope)return res.status(409).json({ok:false,message:'Chưa xác định được bài đang mở.'});
   const binds=[scope,who.studentRef,slot];
   if(!links){
    const {rows:[r]}=await pool.query('SELECT version,links,saved FROM '+table+' WHERE scope=$1 AND student=$2 AND slot=$3',binds);
    return res.json({ok:true,...(r||{version:0,links:[],saved:0})});
   }
   if(!slot.startsWith('extra:')&&(part.receipt||part.status==='submitted'))return res.status(409).json({ok:false,message:'Bài đã nộp.'});
   const sql=version===0?
     'INSERT INTO '+table+' (scope,student,slot,links,saved) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING version':
     'UPDATE '+table+' SET links=$4,saved=$5,version=version+1,updated_at=now() WHERE scope=$1 AND student=$2 AND slot=$3 AND version=$6 RETURNING version';
   const {rows:[row]}=await pool.query(sql,[...binds,links,saved,...(version?[version]:[])]);
   if(!row)return res.status(409).json({ok:false,message:'Nháp đã thay đổi ở nơi khác. Đọc lại trước khi sửa.'});
   res.json({ok:true,version:row.version});
  }catch(error){next(error);}
 });
}
