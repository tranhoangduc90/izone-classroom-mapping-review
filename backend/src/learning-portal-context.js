import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';

// Request-local random IDs only. No credentials, grant or student identifiers.
const requests = new AsyncLocalStorage();
export const portalContext = () => requests.getStore();
export function observePortalRequest(req,res,next) {
  const context={correlation:randomUUID()};
  res.locals.portalContext=context;
  requests.run(context,next);
}
