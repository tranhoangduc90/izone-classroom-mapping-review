import {randomUUID} from 'node:crypto';
import {rateLimit} from 'express-rate-limit';
import {z} from 'zod';
import {authorizeLearningLiveAssignmentSql} from './learning-sql.js';

const uuid = z.string().uuid();
const milliseconds = z.number().int().nonnegative().safe();
const sample = z.object({
  readId:uuid,
  visibleFromMs:milliseconds,
  visibleByMs:milliseconds,
  outcome:z.enum(['rendered','initial','unchanged','superseded','recovery','manual'])
}).strict().refine(value=>value.visibleFromMs<=value.visibleByMs);
const batch = z.object({assignmentId:uuid, samples:z.array(sample).min(1).max(12)}).strict();

function log(logger,type,values) {
  try {logger.info(JSON.stringify({type,schemaVersion:1,...values}));}
  catch { /* Measurement must not delay or fail the product flow. */ }
}

export function draftDisplayReadTiming(logger,{requestAtMs,...identity}) {
  const readId = randomUUID();
  const responseAtMs = Date.now();
  log(logger,'progress_log_draft_display_read',{readId,requestAtMs,responseAtMs,...identity});
  return {readId,requestAtMs,responseAtMs,revision:identity.revision};
}

export function registerDraftDisplayTimings({router,pool,authenticate,assignmentRead,displayTimingClassIds,logger}) {
  if(!displayTimingClassIds.length)return;
  const limit = rateLimit({windowMs:60_000,limit:24,standardHeaders:false,legacyHeaders:false,
    keyGenerator:req=>String(req.reviewer.email).toLowerCase()});
  router.post('/teacher/draft-display-timings',authenticate,limit,async (req,res)=>{
    const parsed = batch.safeParse(req.body);
    if(!parsed.success)return res.sendStatus(400);
    const {assignmentId,samples} = parsed.data;
    try {
      const actor = await assignmentRead(req.reviewer,assignmentId);
      const {rows:[access]} = await pool.query(authorizeLearningLiveAssignmentSql,
        [assignmentId,actor.email,actor.canAccessAllClasses]);
      if(!displayTimingClassIds.includes(String(access?.class_id)))return res.sendStatus(404);
      const receivedAtMs = Date.now();
      for(const entry of samples){
        if(entry.visibleByMs-entry.visibleFromMs>30_000 || entry.visibleByMs>receivedAtMs+5_000 || entry.visibleByMs<receivedAtMs-120_000)continue;
        log(logger,'progress_log_draft_display_sample',{assignmentId,receivedAtMs,...entry});
      }
      return res.status(204).end();
    } catch (error) {
      if([401,403,404].includes(error.status))return res.status(404).end();
      return res.status(503).end();
    }
  });
}
