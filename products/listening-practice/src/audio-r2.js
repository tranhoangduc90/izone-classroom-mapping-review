import {readFileSync} from 'node:fs';
import {createHmac,createHash} from 'node:crypto';
const catalog=JSON.parse(readFileSync(new URL('./r2-audio-catalog.json',import.meta.url),'utf8'));
export const R2_HEADER='X-Izone-Audio-Transport';
export const R2_POLICY='r2-direct-v1';
const PRACTICE_CATALOG='r2-direct-v1-practice-catalog';
const enc=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
const mac=(key,value)=>createHmac('sha256',key).update(value).digest();
function settings(env=process.env){
 if(env.AUDIO_R2_DIRECT_ENABLED!=='true'||!env.AUDIO_R2_DIRECT_CONFIG_FILE)return null;
 try{return JSON.parse(readFileSync(env.AUDIO_R2_DIRECT_CONFIG_FILE,'utf8'));}catch{throw Object.assign(Error('AUDIO_R2_UNAVAILABLE'),{status:503,code:'AUDIO_R2_UNAVAILABLE'});}
}
export function r2Eligible(hash,options={}){
 const c=options.settings??settings(options.env);
 return !!(catalog[hash]&&c?.enabled===true&&Array.isArray(c.assets)&&(c.assets.includes(hash)||c.assets.includes('*')));
}
export function registeredPagesAudio(){
 return Object.fromEntries(Object.values(catalog).filter(asset=>Array.isArray(asset.pagesChunks)).map(asset=>{
  const {sha256,byteLength,url,pagesChunks:chunks}=asset;
  return [sha256,{assetVersion:'sha256-'+sha256,sha256,byteLength,encryptedByteLength:byteLength,
    envelopeVersion:'MP3',url,chunkSize:1048576,chunks}];
 }));
}
// Called only after the native product route has authorized the exact pinned file.
export function issueR2Download(manifest,{requested,eligible=true,now=new Date(),...options}={}){
 if(requested!==R2_POLICY&&requested!==PRACTICE_CATALOG)return undefined;
 const c=options.settings??settings(options.env),asset=catalog[manifest?.sha256];
 if(!r2Eligible(manifest?.sha256,{settings:c,env:options.env}))return undefined;
 if(asset.pagesChunks&&requested!==PRACTICE_CATALOG)return undefined;
 if(!eligible&&!(Array.isArray(c.adoptExistingAssets)&&c.adoptExistingAssets.includes(manifest.sha256)))return undefined;
 if(!asset||manifest.url!==asset.url||manifest.byteLength!==asset.byteLength||manifest.envelopeVersion!=='MP3')throw Object.assign(Error('AUDIO_R2_MANIFEST_DENIED'),{status:403,code:'AUDIO_R2_MANIFEST_DENIED'});
 return signAsset(c,asset,now);
}
function signAsset(c,asset,now){
 if(!/^[a-f0-9]{32}$/.test(c.accountId||'')||!c.bucket||!c.accessKeyId||!c.secretAccessKey)throw Object.assign(Error('AUDIO_R2_UNAVAILABLE'),{status:503,code:'AUDIO_R2_UNAVAILABLE'});
 const date=now.toISOString().replace(/[:-]|\.\d{3}/g,''),day=date.slice(0,8),scope=day+'/auto/s3/aws4_request';
 const host=c.accountId+'.r2.cloudflarestorage.com',pathname='/'+[c.bucket,...asset.key.split('/')].map(enc).join('/');
 const query=Object.entries({'X-Amz-Algorithm':'AWS4-HMAC-SHA256','X-Amz-Credential':c.accessKeyId+'/'+scope,'X-Amz-Date':date,'X-Amz-Expires':'600','X-Amz-SignedHeaders':'host'}).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>enc(k)+'='+enc(v)).join('&');
 const canonical=['GET',pathname,query,'host:'+host+'\n','host','UNSIGNED-PAYLOAD'].join('\n');
 const stringToSign=['AWS4-HMAC-SHA256',date,scope,createHash('sha256').update(canonical).digest('hex')].join('\n');
 const signing=mac(mac(mac(mac('AWS4'+c.secretAccessKey,day),'auto'),'s3'),'aws4_request');
 return {version:1,policy:R2_POLICY,method:'GET',url:'https://'+host+pathname+'?'+query+'&X-Amz-Signature='+mac(signing,stringToSign).toString('hex'),sha256:asset.sha256,byteLength:asset.byteLength,validForSeconds:600,fallback:'public-pages',chunkSize:524288,chunks:asset.chunks};
}

// WAVs are independent of the exam MP3 catalogue. Call after checking the learner and step.
const preparations={
  "0": {
    "sha256": "14155aceed78a0517b1cd415623f458fa1e97b1eeb5efac02fbcc138f4157f29",
    "byteLength": 191438,
    "key": "listening-preparation/14155aceed78a0517b1cd415623f458fa1e97b1eeb5efac02fbcc138f4157f29.wav",
    "pages": "https://tranhoangduc90.github.io/izone-ai-team-pages/listening-practice/audio-assets/preparation/0-14155aceed78a051.wav"
  },
  "1": {
    "sha256": "a5ace32290165033f179c2999ffe1069578b206537f7c4ee3b830c19ea6d187a",
    "byteLength": 198494,
    "key": "listening-preparation/a5ace32290165033f179c2999ffe1069578b206537f7c4ee3b830c19ea6d187a.wav",
    "pages": "https://tranhoangduc90.github.io/izone-ai-team-pages/listening-practice/audio-assets/preparation/1-a5ace32290165033.wav"
  },
  "2": {
    "sha256": "524e1b78949c8a6ef72728b99e4d118e6513dc99e5b721a5ccd872bf31c643f1",
    "byteLength": 142046,
    "key": "listening-preparation/524e1b78949c8a6ef72728b99e4d118e6513dc99e5b721a5ccd872bf31c643f1.wav",
    "pages": "https://tranhoangduc90.github.io/izone-ai-team-pages/listening-practice/audio-assets/preparation/2-524e1b78949c8a6e.wav"
  },
  "3": {
    "sha256": "d666fd45ec536ff44b906d949cf36deba6e5cc874d7a84fb03d00a3169629e12",
    "byteLength": 149462,
    "key": "listening-preparation/d666fd45ec536ff44b906d949cf36deba6e5cc874d7a84fb03d00a3169629e12.wav",
    "pages": "https://tranhoangduc90.github.io/izone-ai-team-pages/listening-practice/audio-assets/preparation/3-d666fd45ec536ff4.wav"
  },
  "cycling": {
    "sha256": "aea4cc765b96bd8ffd0404ee3d1677fc831cb6636bc78b985988171b02e3357b",
    "byteLength": 3536936,
    "key": "listening-preparation/aea4cc765b96bd8ffd0404ee3d1677fc831cb6636bc78b985988171b02e3357b.wav",
    "pages": "https://tranhoangduc90.github.io/izone-ai-team-pages/listening-practice/audio-assets/preparation/cycling-aea4cc765b96bd8f.wav"
  }
};
export function preparationGrant(id,sha256,pagesOnly=false,options={}){
 const asset=Object.hasOwn(preparations,id)&&preparations[id];
 if(!asset||asset.sha256!==sha256)throw Object.assign(Error('UNKNOWN_CLIP'),{status:403});
 const result={id,version:1,sha256,byteLength:asset.byteLength,pages:asset.pages,mime:'audio/wav'};
 if(!pagesOnly){
  try{
   const c=options.settings??settings(options.env);
   if(c?.enabled&&Array.isArray(c.assets)&&(c.assets.includes('*')||c.assets.includes(sha256))){
    result.primary=signAsset(c,asset,options.now||new Date()).url;
    result.validForSeconds=600;
   }
  }catch{/* The authorized, immutable public copy remains available. */}
 }
 return result;
}
export async function legacyPreparationBytes(grant,backup){
 for(const url of [!backup&&grant.primary,grant.pages].filter(Boolean)){
  try{
   const r=await fetch(url,{signal:AbortSignal.timeout(6500),redirect:'error'});
   if(!r.ok)continue;
   const bytes=Buffer.from(await r.arrayBuffer());
   if(bytes.length===grant.byteLength&&createHash('sha256').update(bytes).digest('hex')===grant.sha256)return bytes;
  }catch{/* Never log a signed URL. */}
 }
 throw Object.assign(Error('AUDIO_UNAVAILABLE'),{status:503,code:'AUDIO_UNAVAILABLE'});
}
