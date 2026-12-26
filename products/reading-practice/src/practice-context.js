// Chỉ dùng cho học viên thực chiến. Báo cáo giáo viên vẫn dùng snapshot lịch sử.
export function practiceContext({url,key,fetcher,clock,fail}){
 function unavailable(){fail('PRACTICE_ROSTER_UNAVAILABLE','Chưa xác minh được danh sách lớp đang học. Hãy thử lại sau.',503);}
 async function load(){
   const response=await fetcher(url.replace(/\/$/,'')+'/v1/practice/rooms',{
    headers:{'x-k67-context-key':key},signal:AbortSignal.timeout(5000)});
   if(!response.ok)throw Error();
   const {apiVersion,capturedAt,members}=await response.json();
   const age=clock()-Date.parse(capturedAt);
   if(apiVersion!==1||!Number.isFinite(age)||age < -5000||age>120000||!Array.isArray(members)||!members.length)throw Error();
   const classes=new Map(),codes=new Set(),refs=new Set();
   for(const {id,classCode,ready,studentRef,name} of members){
    if(typeof id!=='string'||!(/^[1-9][0-9]*$/).test(id)||typeof classCode!=='string'||!(/^IC[0-9]+$/).test(classCode)||typeof ready!=='boolean')throw Error();
    if(!classes.has(id)){
     if(codes.has(classCode))throw Error();
     codes.add(classCode);
     classes.set(id,{id,classCode,ready,students:[]});
    }
    const row=classes.get(id);
    if(row.classCode!==classCode||row.ready!==ready)throw Error();
    if(studentRef===null&&name===null)continue;
    if(typeof studentRef!=='string'||!(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/).test(studentRef)
     ||refs.has(studentRef)||typeof name!=='string'||!name.trim())throw Error();
    refs.add(studentRef);
    row.students.push({studentRef,name});
   }
   return classes;
 }
 async function rooms(){
  try{return await load();}catch{return unavailable();}
 }
 // Mỗi thao tác giữ đúng một bản lớp và học viên, không dùng lại ở thao tác sau.
 function view(read){
  async function classes(){
   return Array.from((await read()).values(),({id,classCode})=>({id,classCode}));
  }
  async function roster(id){
   const row=(await read()).get(String(id));
   if(!row)return [];
   if(!row.ready)return unavailable();
   return row.students;
  }
  async function student(id,ref){return(await roster(id)).find(s=>s.studentRef===ref);}
  return {classes,roster,student};
 }
 async function forSelection(){
  const current=await rooms();
  return view(()=>current);
 }
 return {...view(rooms),forSelection};
}

export async function selectionView(enrolled){
 // Một số bộ kết nối cũ đã cung cấp trực tiếp danh sách cố định.
 return enrolled.forSelection ? enrolled.forSelection() : enrolled;
}
