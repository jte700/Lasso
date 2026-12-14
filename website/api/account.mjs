// /api/account/<route>: sign-up, sign-in and sessions for Lasso accounts (routes in api/_lib/accounts/handlers.mjs).
// Needs DATABASE_URL (Postgres, schema in db/migrations) and RESEND_API_KEY for the emailed codes.
import { postgres } from './_lib/accounts/db.mjs';
import { createAccountHandlers } from './_lib/accounts/handlers.mjs';
import { resendMailer } from './_lib/accounts/mail.mjs';
import { createAccounts } from './_lib/accounts/service.mjs';

let accounts = null;
async function open() {
  if (accounts) return accounts;
  const db = await postgres();
  if (!db) return null;
  accounts = createAccounts({ db, mail: resendMailer() });
  return accounts;
}

const handle = createAccountHandlers({ accounts: open });
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
