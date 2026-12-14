import { postgres } from './_lib/accounts/db.mjs';
import { createAccounts } from './_lib/accounts/service.mjs';
import { createShareHandlers } from './_lib/shares.mjs';

let accounts = null;
async function authenticate(request) {
  const token = request.headers.get('x-lasso-account')?.trim() || '';
  if (!token) return null;
  if (!accounts) {
    const db = await postgres();
    if (!db) return null;
    accounts = createAccounts({ db });
  }
  const session = await accounts.authenticate(token);
  return session?.userId ?? null;
}

const handlers = createShareHandlers({ authenticate });
export const POST = request => handlers.POST(request);
export const DELETE = request => handlers.DELETE(request);
