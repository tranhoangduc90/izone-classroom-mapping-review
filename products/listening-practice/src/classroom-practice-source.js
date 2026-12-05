import {readFileSync} from 'node:fs';
import {fail} from './domain.js';

const product='listening';
export function classroomPracticeSource(env=process.env,fetcher=fetch){
 const prefix=product.toUpperCase()+'_PRACTICE_CLASSROOM_VERIFY_';
 const address=env[prefix+'URL'],keyFile=env[prefix+'KEY_FILE'];
 if(!address&&!keyFile)return undefined;
 if(!address||!keyFile)throw Error('CLASSROOM_PRACTICE_VERIFY_CONFIG_INVALID');
 const key=readFileSync(keyFile,'utf8').trim();
 const url=new URL(address);
 if(key.length<32||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||
   url.pathname!=='/internal/classroom-practice/'+product+'_practice/verify')
  throw Error('CLASSROOM_PRACTICE_VERIFY_CONFIG_INVALID');

 return async (target,account)=>{
  let response,proof;
  try{
   response=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{'content-type':'application/json',authorization:'Bearer '+key},
    body:JSON.stringify({target,...(account?{account:{sub:account.sub,email:account.email}}:{})})});
   proof=await response.json();
  }catch{
   fail('OWNER_SOURCE_UNAVAILABLE','Chưa kết nối được nguồn xác minh Classroom.',503);
  }
  if(response.status===403){
   const review=proof.error==='CTA_PRACTICE_ERP_REVIEW_REQUIRED';
   fail(review?'CLASSROOM_PRACTICE_ERP_REVIEW_REQUIRED':'CLASSROOM_PRACTICE_OWNER_MISMATCH',
    review?'Tài khoản Classroom cần được đối chiếu với hồ sơ ERP.':'Classroom chưa xác minh được chủ bản Homework.',403);
  }
  if(!response.ok||proof.ok!==true||typeof proof.name!=='string'||!proof.name.trim())
   fail('OWNER_SOURCE_UNAVAILABLE','Nguồn Classroom chưa xác nhận được bản Homework.',503);
  return {name:proof.name};
 };
}
