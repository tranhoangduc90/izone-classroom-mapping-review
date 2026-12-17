import {readFileSync} from 'node:fs';

export const FROZEN_FOOD_CODE = '67-practice-reading_c20_t3_p1_frozen_food';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const valid = (values, count, check) =>
 Array.isArray(values) && values.length === count && values.every(check);

// Keep lesson-specific checks beside the private pack loader. No answer keys in Pages.
export function validateFrozenFood(pack) {
 const evidenceCounts = [1,2,2,1];
 const words = ['conserving','insulated','shipment','were rationed','affordable','gradually'];
 const feedback = row => nonempty(row?.explanation) && nonempty(row.hint);
 if (pack?.code !== FROZEN_FOOD_CODE || pack.title !== 'Frozen Food' ||
     !nonempty(pack.contentVersion) || !nonempty(pack.version) || pack.version.length > 80 ||
     !nonempty(pack.document) || pack.document.split('__MATERIALS_PRE_SETUP__').length !== 2 ||
     !words.every(word => nonempty(pack.glossary?.[word])) || Object.keys(pack.glossary).length !== words.length ||
     !valid(pack.vocabulary, 6, (row,i) => feedback(row) && row.id === 'v'+i && ['A','B','C'].includes(row.answer)) ||
     !valid(pack.practice, 4, (row,i) => feedback(row) && row.id === 'p'+i &&
      (i<2 ? row.kind==='word' && typeof row.answer==='string' && /^[a-z]+$/i.test(row.answer) :
       row.kind==='judgment' && ['TRUE','FALSE','NOT GIVEN'].includes(row.answer)) &&
      valid(row.evidence,evidenceCounts[i],id => typeof id==='string' && /^(A[1-4]|B[1-3])$/.test(id)) &&
      new Set(row.evidence).size===row.evidence.length))
  throw new Error('Invalid Frozen Food material');
 return pack;
}

// Atomic replacement of the scope switches just this lesson. Missing or invalid files
// block new starts for the affected lesson without disabling existing attempts.
export function frozenFoodConfig({scopePath,packPath}) {
 if(!scopePath && !packPath)return null;
 const read = path => JSON.parse(readFileSync(path,'utf8'));
 let pack;
 try { pack = validateFrozenFood(read(packPath)); } catch { pack = null; }
 return {pack, async classes(mappingPool) {
  const codes = read(scopePath);
  if(codes?.currentK67 === true) {
   const {rows}=await mappingPool.query('SELECT class_code,class_id::text AS id FROM mapping.k67_cta_classes');
   const current=new Map(rows.map(row=>[row.class_code,row.id]));
   if(!current.size || current.size!==rows.length)throw new Error('Invalid K67 class scope');
   return current;
  }
  if(!Array.isArray(codes) || codes.length>150 || !codes.every(code=>nonempty(code)&&code===code.trim()&&code.length<=80))
   throw new Error('Invalid Frozen Food scope');
  return new Set(codes);
 }};
}
