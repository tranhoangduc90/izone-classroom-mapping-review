import pg from 'pg';
import {reuseLearningQueryPlans,reuseTeacherSessionQueryPlans} from './learning-query-plans.js';

const { Pool } = pg;

// Tạo pool kết nối nhỏ để API không chiếm hết connection của PostgreSQL.
export function createDatabasePool(config) {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'izone_mapping_review_api'
  });

  reuseTeacherSessionQueryPlans(pool);
  pool.on('error', () => {
    // Không ghi connection string hoặc dữ liệu truy vấn vào log.
    console.error('PostgreSQL pool gặp lỗi kết nối nền.');
  });
  return pool;
}

// Progress Log dùng pool/role riêng để không kế thừa quyền rộng của API mapping.
export function createLearningDatabasePool(config) {
  const pool = new Pool({
    connectionString: config.learningDatabaseUrl,
    max: config.learningDbPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'izone_learning_api'
  });

  reuseLearningQueryPlans(pool);
  pool.on('error', () => {
    // Không ghi connection string, token hoặc nội dung học viên vào log.
    console.error('PostgreSQL pool Progress Log gặp lỗi kết nối nền.');
  });
  return pool;
}

// Speaking Homework dùng role riêng để không cấp quyền của API mapping cho worker.
export function createSpeakingHomeworkDatabasePool(config) {
  const pool = new Pool({
    connectionString: config.speakingHomeworkDatabaseUrl,
    max: config.speakingHomeworkDbPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'izone_speaking_homework_api'
  });
  pool.on('error', () => console.error('PostgreSQL pool Speaking Homework gặp lỗi kết nối nền.'));
  return pool;
}

// Chạy một thao tác trong transaction; lỗi ở bất kỳ bước nào đều rollback.
export async function withTransaction(pool, work, timing) {
  const started=timing&&performance.now();
  let client;
  try{client=await pool.connect();}
  finally{if(timing)timing.poolWaitMs=Math.round(performance.now()-started);}
  const acquired=timing&&performance.now();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    if(timing)timing.transactionMs=Math.round(performance.now()-acquired);
    client.release();
  }
}
