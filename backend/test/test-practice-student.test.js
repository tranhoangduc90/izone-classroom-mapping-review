import test from 'node:test';
import assert from 'node:assert/strict';
import {withStudentStateCapabilities} from '../src/test-practice-student-progress.js';
test('Student state capability is opt-in and never mutates native or legacy DTOs',()=>{
 const value={capabilities:{compactPulseAck:true},identity:{bindingId:'fixture'}};assert.equal(withStudentStateCapabilities(value,false),value);const enabled=withStudentStateCapabilities(value,true);assert.equal(enabled.capabilities.studentStateStream,true);assert.equal(enabled.capabilities.studentResultRevision,true);assert.equal(enabled.capabilities.studentStateIntervalMs,30000);assert.deepEqual(value,{capabilities:{compactPulseAck:true},identity:{bindingId:'fixture'}});const error={error:{code:'UNAUTHORIZED'}};assert.equal(withStudentStateCapabilities(error,true),error);
});
