import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {postgresFixture,publishedFixture} from './learning-postgres-fixture.js';
import {createLearningFormDraftService} from '../src/learning-form-drafts.js';
import {createLearningFormLibrary} from '../src/learning-form-library.js';
import {previewFormImport} from '../src/learning-form-import.js';
import {createLearningService} from '../src/learning-service.js';
import {createScheduleMonitor} from '../src/learning-schedule-reconciliation.js';
import {importReviewContent} from '../src/learning-form-authoring.js';
import {readCourseCurrentRoster,rosterIsVerified} from '../src/learning-course-overview.js';
import {provisionPortalRosterRefs} from '../src/learning-portal-roster-provision.js';
import {createIntradayClassRoster} from '../src/learning-intraday-class-roster.js';
import {createPortalClassRosterReader} from '../src/learning-portal-class-roster.js';

test('Giao bù từ danh sách mới, đổi người cùng sĩ số, thiếu ô gốc và đối soát', {timeout:60000},async t=>{
  const clock={value:'2026-11-05T03:00:00Z'};
  const saved={...process.env};
  t.after(()=>{for(const k of ['LEARNING_DELIVERY_LIVE_ROSTER','LEARNING_DELIVERY_MAKEUP','LEARNING_PORTAL_INTRADAY_CLASS_IDS']){
    if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];
  }});
  process.env.LEARNING_DELIVERY_LIVE_ROSTER='all';
  process.env.LEARNING_DELIVERY_MAKEUP='1';
  delete process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS;
  const f=await postgresFixture({asApplication:true,studentCount:15,clock});
  try{
    for(const file of ['202609160005_publisher_account_lookup.sql','202610010001_progress_log_form_drafts.sql',
      '202610220002_form_library.sql','202610280001_form_publications.sql','202611040001_form_assignment_portal_target.sql'])
      await f.pool.query(await readFile(new URL('../ops/learning-migrations/'+file,import.meta.url),'utf8'));
    await f.pool.query(`ALTER TABLE mapping.reviewer_account ADD COLUMN role text DEFAULT 'teacher';
      INSERT INTO mapping.erp_class_membership_snapshot SELECT erp_course_class_id,erp_student_contact_id FROM mapping.student_mapping_review;
      INSERT INTO learning.course_content_authority(reviewer_email,course_code,can_self_approve_scored_forms,grant_reference)
        VALUES('teacher@example.test','56',true,'Native isolated fixture only');`);
    const startsAt='2026-11-04 18:30:00',endsAt='2026-11-04 21:00:00';
    const slot={erpSessionId:'71901',startsAt,endsAt,date:'2026-11-04',statusCode:1};
    const prior={erpSessionId:'71900',startsAt:'2026-11-03 18:30:00',endsAt:'2026-11-03 21:00:00',date:'2026-11-03',statusCode:1};
    const upcoming={erpSessionId:'71902',startsAt:'2026-11-05 18:30:00',endsAt:'2026-11-05 21:00:00',date:'2026-11-05',statusCode:0};
    const schedule={classId:'2139',sessions:[prior,slot,upcoming]};
    const portalAssignmentReader=async()=>schedule;
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    const drafts=createLearningFormDraftService({pool:f.clockPool,portalAssignmentReader});
    const {pool,clockPool}=f;
    for(const name of ['202611300010_assignment_roster_operation.sql','202611300011_progress_log_intraday_roster.sql'])
      await pool.query(await readFile(new URL('../ops/learning-migrations/'+name,import.meta.url),'utf8'));
    await pool.query(`CREATE TABLE IF NOT EXISTS learning.class_student_public_ref(
      erp_course_class_id bigint,erp_student_contact_id bigint,student_ref uuid UNIQUE,
      PRIMARY KEY(erp_course_class_id,erp_student_contact_id));
      GRANT SELECT,INSERT ON learning.class_student_public_ref TO learning_api;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN source_state text DEFAULT 'active',
        ADD COLUMN registration_status text DEFAULT 'on_going'`);
    let tick=Date.parse(clock.value),swap=false,missing=false,empty=false;
    const portalRoster=createPortalClassRosterReader({clock:()=>++tick,tokenReader:{get:async()=>'fixture'},
      fetchImpl:async()=>{
        const regs=Array.from({length:16},(_,i)=>({student_id:9001+i,full_name:'Fixture '+i,
          status:i===(swap?0:15)?'transferred':'on_going'}));
        return Response.json({meta:{class_registrations:regs,class_sessions:[{class_session_id:71901,course_class_id:2139,status:1,session_start_datetime:startsAt.replace(" ","T")}]},
          data:empty?[]:regs.slice(0,missing?15:16).map(r=>({student_id:r.student_id,class_session_id:71901}))});
      }});
    const refreshClassRoster=createIntradayClassRoster({pool:clockPool,portalRoster});
    const service=createLearningService({pool:clockPool,portalAssignmentReader,refreshClassRoster});
    const payload=previewFormImport('type,prompt,skill\nreflection,Phiếu kiểm thử Portal,reading').payload;
    payload.definition.courseCode='56';
    const draft=await drafts.create({classId:'2139',sessionNumber:1,operationId:randomUUID(),...payload,reviewer});
    await drafts.approve({id:draft.id,expectedRevision:1,expectedHash:draft.contentHash,reviewer});
    const publication=await drafts.publishLibrary({id:draft.id,expectedRevision:1,operationId:randomUUID(),reviewer});
    t.mock.timers.enable({apis:['Date'],now:new Date(clock.value)});
    const read=()=>service.getTeacherAssignmentSessions({classId:'2139',source:'portal',reviewer,refresh:'1',assertAssignable:async()=>'4'});
    const before=await read();
    assert.equal(before.rosterCount,15);
    const session=before.sessions.find(s=>s.sessionNumber===2);
    assert.equal(session.makeup,true);
    const target={classId:'2139',sessionNumber:2,portalTarget:session.portalTarget,makeupReason:'Gián đoạn đồng bộ',rosterRevision:before.rosterRevision};
    const operationId=randomUUID();
    const send=async()=> (await drafts.assignPublication({id:publication.id,targets:[target],operationId,reviewer,
      assertAssignable:async id=>({...await refreshClassRoster(id,{fresh:true}),sources:new Map([[id,'intraday']])})})).results[0];
    swap=true;
    assert.equal((await send()).error,'DRAFT_ROSTER_CHANGED');
    const after=await read();
    assert.equal(after.rosterCount,15);
    assert.notEqual(after.rosterRevision,before.rosterRevision);
    target.rosterRevision=after.rosterRevision;
    missing=true;
    assert.equal((await send()).error,'MAKEUP_ROSTER_UNVERIFIED');
    assert.equal((await pool.query('SELECT id FROM learning.form_assignment')).rowCount,0);
    missing=false;
    await pool.query(`CREATE TABLE learning.progress_log_roster_sync(erp_course_class_id bigint,source_run_id bigint,
      source_observed_at timestamptz,state text,eligible int,verified int);
      INSERT INTO learning.progress_log_roster_sync VALUES(2139,2626,'2026-11-04T21:30:00Z','verified',15,15);
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN sync_run_id bigint DEFAULT 2626,
        ADD COLUMN registration_updated_at timestamptz DEFAULT '2026-11-04T11:29:59Z',
        ADD COLUMN last_seen_at timestamptz DEFAULT '2026-11-04T21:30:00Z';
      GRANT SELECT ON mapping.erp_class_membership_snapshot,learning.progress_log_roster_sync TO learning_api;
      DELETE FROM mapping.erp_class_membership_snapshot;
      INSERT INTO mapping.erp_class_membership_snapshot(erp_course_class_id,erp_student_contact_id)
        SELECT 2139,n FROM generate_series(9001,9015) n`);
    empty=true;
    assert.equal((await send()).error,'MAKEUP_ROSTER_UNVERIFIED');
    await pool.query("UPDATE mapping.erp_class_membership_snapshot SET erp_student_contact_id=9016 WHERE erp_student_contact_id=9001");
    for(const update of ["registration_updated_at='2026-11-04T11:30:00Z'","registration_updated_at=NULL",
      "sync_run_id=2625","last_seen_at='2026-11-04T11:29:00Z'","registration_status='transferred'"]){
      await pool.query('UPDATE mapping.erp_class_membership_snapshot SET '+update+' WHERE erp_student_contact_id=9016');
      assert.equal((await send()).error,'MAKEUP_ROSTER_UNVERIFIED',update);
      await pool.query("UPDATE mapping.erp_class_membership_snapshot SET registration_updated_at=DEFAULT,sync_run_id=DEFAULT,last_seen_at=DEFAULT,registration_status=DEFAULT");
    }
    empty=false;missing=true;
    assert.equal((await send()).error,'MAKEUP_ROSTER_UNVERIFIED');
    empty=true;
    assert.equal((await pool.query('SELECT id FROM learning.form_assignment')).rowCount,0);
    const result=await send();
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal((await send()).delivery.replayed,true);
    const rows=await pool.query('SELECT makeup_reason, makeup_evidence, opens_at, closes_at FROM learning.form_assignment');
    assert.equal(rows.rowCount,1);
    assert.equal(rows.rows[0].makeup_evidence,'erp:2626');
    assert.equal(rows.rows[0].makeup_reason,target.makeupReason);
    assert.equal(rows.rows[0].closes_at-rows.rows[0].opens_at,86400000);
    assert.deepEqual((await pool.query('SELECT erp_student_contact_id FROM learning.form_assignment_roster ORDER BY 1')).rows.map(row=>Number(row.erp_student_contact_id)),Array.from({length:15},(_,i)=>9002+i));
  }finally{await f.close();}
});
