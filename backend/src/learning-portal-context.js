import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';

// Request-local random IDs only. No credentials, grant or student identifiers.
const requests = new AsyncLocalStorage();
export const portalContext = () => requests.getStore();
export function observePortalRequest(req,res,next) {
  const context={correlation:randomUUID()};
  if(req.get?.('origin')==='https://tranhoangduc90.github.io'){
    const ids=/^application\/json,application\/x-pl-([a-f0-9]{24})\.([1-9][0-9]{0,2})\.([a-f0-9]{24})$/u.exec(req.get('accept')||'');
    if(ids)Object.assign(context,{clientAction:ids[1],clientSequence:Number(ids[2]),clientRequest:ids[3]});
  }
  res.locals.portalContext=context;
  requests.run(context,next);
}
