export async function verifyPracticeAccount(scope,fail,fetcher=fetch){
 const denied=()=>fail('PRACTICE_ACCOUNT_REQUIRED','Hãy tải lại trang để xác minh tài khoản Google của lớp.',403);
 if(typeof scope.ticket!=='string'||!(/^[\w-]{43}$/).test(scope.ticket))return denied();
 let result;
 try{
  const r=await fetcher('https://ducizone.ddns.net/homework-writing67-api/api/access/practice-confirm',{
   method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
   body:JSON.stringify(scope),signal:AbortSignal.timeout(10000)});
  if(r.status===403)result=false;
  else if(r.ok)result=(await r.json()).verified;
 }catch{}
 if(result===false)return denied();
 if(result!==true)fail('PRACTICE_IDENTITY_UNAVAILABLE','Chưa xác minh được tài khoản. Hãy thử lại.',503);
}
