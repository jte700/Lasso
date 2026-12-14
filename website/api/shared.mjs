import { createShareHandlers } from './_lib/shares.mjs';
export const GET = request => createShareHandlers().GET(request);
