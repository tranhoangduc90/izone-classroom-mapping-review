// Nhận lớp và lượt ERP đã đọc lại; xem trước mặc định. Lượt áp dụng cần dấu vân tay từ lượt xem trước.
import {parseArgs} from 'node:util';
import {loadConfig} from '../src/config.js';
import {createLearningDatabasePool} from '../src/db.js';
import {provisionPortalRosterRefs} from '../src/learning-portal-roster-provision.js';

const {values} = parseArgs({options:{
  'class-id':{type:'string'}, 'source-run-id':{type:'string'}, 'expected-count':{type:'string'},
  fingerprint:{type:'string'}, apply:{type:'boolean',default:false}
}});
const pool = createLearningDatabasePool(loadConfig());
try {
  const result = await provisionPortalRosterRefs(pool,{
    classId:values['class-id'], sourceRunId:values['source-run-id'], expectedCount:Number(values['expected-count']),
    expectedFingerprint:values.fingerprint, apply:values.apply
  });
  console.log(JSON.stringify({mode:values.apply?'apply':'preview',...result}));
} catch (error) {
  console.error(JSON.stringify({code:/^PROGRESS_ROSTER_[A-Z_]+$/u.test(error.message)?error.message:error.code||'PROGRESS_ROSTER_FAILED'}));
  process.exitCode = 1;
} finally {
  await pool.end();
}
