// Shared only by the direct selector and its live membership checks.
export async function speakingWebRooms(pool) {
 const {rows}=await pool.query(`SELECT class_id,class_code,course_id,ready,student_ref,name
   FROM mapping.speaking67_web_members ORDER BY class_code,name,student_ref`);
 const ids=new Map(),codes=new Set(),refs=new Set();
 for(const {class_id,class_code,course_id,ready,student_ref,name} of rows){
  const id=String(class_id);
  if(!/^[1-9]\d*$/.test(id)||!/^IC\d+$/.test(class_code)||typeof ready!=='boolean')throw Error('SPEAKING_SCOPE_INVALID');
  if(!ids.has(id)){
   if(codes.has(class_code))throw Error('SPEAKING_SCOPE_CONFLICT');
   codes.add(class_code);ids.set(id,{scope:{class_id,class_code,course_id},ready,students:[]});
  }
  const room=ids.get(id);
  if(room.scope.class_code!==class_code||room.scope.course_id!==course_id||room.ready!==ready)throw Error('SPEAKING_SCOPE_CONFLICT');
  if(!ready||student_ref===null)continue;
  if(!name||!student_ref||refs.has(student_ref))throw Error('SPEAKING_MEMBER_CONFLICT');
  refs.add(student_ref);room.students.push({student_ref,name,google_user_id:null});
 }
 return {classes:Array.from(ids.values(),v=>v.scope),students(id){
  const room=ids.get(String(id));
  if(!room?.ready)throw Error('SPEAKING_ROSTER_UNAVAILABLE');
  return room.students;
 }};
}

export async function requireSpeakingAccount(input,authorization,service,fail,fetcher=fetch) {
 if(input.documentId)return;
 const ticket=/^Bearer ([\w-]{43})$/.exec(authorization)?.[1];
 const deny=()=>fail('SPEAKING_ACCOUNT_REQUIRED','Hãy xác minh tài khoản Google của bạn rồi mở lại bài.',403);
 if(!ticket)return deny();
 const {assignmentCode:code,classCode:classRef,studentRef}=input;
 const classes=await service.classes({assignmentCode:code});
 const list=classes.filter(item=>item.classCode===classRef);
 if(list.length!==1)return deny();
 let verified;
 try{
  const response=await fetcher('https://ducizone.ddns.net/homework-writing67-api/api/access/practice-confirm',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json'},
   body:JSON.stringify({ticket,classRef,studentRef,classId:list[0].classRef,code})});
  if(response.status===403)verified=false;
  else if(response.ok)verified=(await response.json()).verified;
 }catch{}
 if(verified===false)return deny();
 if(verified!==true)fail('SPEAKING_ACCOUNT_UNAVAILABLE','Chưa xác minh được tài khoản. Hãy thử lại.',503);
}
