import test from 'node:test';
import assert from 'node:assert/strict';
import { speaking403 } from '../src/speaking-google-403.js';
import { createSpeakingProgressGoogle } from '../src/speaking-progress-google.js';

test('Docs 403 distinguishes usage limits from permissions and stops after one write', async () => {
  for (const [reason,kind,message] of [['rateLimitExceeded','QUOTA',/hạn mức/],['insufficientPermissions','PERMISSION',/quyền/]]) {
    const requests = [];
    const gateway = createSpeakingProgressGoogle({ credentials:{}, call:async (url,options)=>{
      if(url.startsWith('https://oauth2.googleapis.com/'))return Response.json({access_token:'stub',expires_in:600});
      requests.push(options.method);
      return Response.json({error:{status:'PERMISSION_DENIED',errors:[{reason}]}},{status:403});
    }});
    await assert.rejects(gateway.write('fakeDoc',{}), {code:'DOC_HTTP_403_'+kind,httpStatus:403,message});
    assert.deepEqual(requests,['POST']);
  }
  for(const body of ['invalid',' '.repeat(65537),JSON.stringify({error:{message:'quotaExceeded'}})]){
    assert.equal(await speaking403(new Response(body,{status:403})),undefined);
  }
});
