// Operator only. Pass a dedicated PostgreSQL client, outside any transaction.
import {schemaName} from './sitting.mjs';
export async function provision(db,action,record) {
  await db.query('BEGIN');
  try {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('mock56:sitting-creation'))");
    await db.query('CREATE TABLE IF NOT EXISTS public.mock56_activation(singleton boolean PRIMARY KEY CHECK(singleton), enabled_ms bigint)');
    await db.query('CREATE TABLE IF NOT EXISTS public.mock56_sitting(exam_id text PRIMARY KEY, created_ms bigint NOT NULL, enabled_ms bigint,writing_version text NOT NULL,image_sha text NOT NULL)');
    await db.query('INSERT INTO public.mock56_activation VALUES(true,NULL) ON CONFLICT DO NOTHING');
    const now="floor(extract(epoch from clock_timestamp())*1000)::bigint";
    if(action==='enable'||action==='disable'){
      await db.query('UPDATE public.mock56_activation SET enabled_ms='+(action==='enable'?'COALESCE(enabled_ms,'+now+')':'NULL'));
    }else if(action==='create'){
      const {examId,writingVersion,imageSha}=record;
      const schema=schemaName(examId);
      if(!/^[a-f0-9]{16}$/.test(writingVersion)||!/^[a-f0-9]{64}$/.test(imageSha))
        throw new Error('MOCK_SITTING_ASSET');
      await db.query('CREATE SCHEMA '+schema);
      await db.query('GRANT USAGE, CREATE ON SCHEMA '+schema+' TO mock_test_k56_app');
      await db.query('GRANT SELECT ON public.mock56_sitting TO mock_test_k56_app');
      await db.query('INSERT INTO public.mock56_sitting(exam_id,created_ms,enabled_ms,writing_version,image_sha) SELECT $1,'+now+',enabled_ms,$2,$3 FROM public.mock56_activation WHERE singleton',[examId,writingVersion,imageSha]);
    }else throw new Error('MOCK_SITTING_ACTION');
    await db.query('COMMIT');
  }catch(error){await db.query('ROLLBACK');throw error}
}
