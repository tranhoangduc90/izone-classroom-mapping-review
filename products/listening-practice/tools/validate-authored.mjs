import {readFile} from 'node:fs/promises';
import {registerAuthoredLesson} from '../src/authored-content.js';
import {validateContent} from '../src/domain.js';

// Sinh từ packages/practice-context/validate-authored.mjs.in cho Listening.
// Chỉ kiểm gói riêng tư bằng engine thật; không nạp database hay mở bài.
try{
 const bundle=JSON.parse(await readFile(process.argv[2],'utf8'));
 const definition=bundle?.definition,lesson=definition?.lesson;
 if(definition?.authored!==true||!lesson)throw Error('AUTHORED_LESSON_REQUIRED');
 if('Listening'==='Listening'){
  if(!Number.isInteger(lesson.audioMs)||!definition.audio)throw Error('LISTENING_AUDIO_REQUIRED');
 }else if(lesson.audioMs!==undefined||definition.audio!==undefined){
  throw Error('READING_AUDIO_UNEXPECTED');
 }
 registerAuthoredLesson(lesson);validateContent(bundle);
 console.log(JSON.stringify({outcome:'passed',code:bundle.code,questionCount:Object.keys(bundle.key).length}));
}catch(e){console.error(e.message);process.exitCode=1;}
