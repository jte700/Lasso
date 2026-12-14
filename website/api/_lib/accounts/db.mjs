// Postgres for accounts. DATABASE_URL names it; Vercel's Neon integration also
// sets POSTGRES_URL, which is read when DATABASE_URL is missing. The account
// code only ever calls query(text, params), one statement at a time, so the
// same code runs on node-postgres in production and on PGlite in the tests.

let pending = null;

/** The site's database, or null when none is configured. `pg` is loaded only here, on first use. */
export function postgres(env = process.env) {
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (!url) return null;
  pending ??= import('pg').then(({ default: pg }) => fromPool(new pg.Pool({
    connectionString: url,
    // A serverless function serves one request at a time; a few connections cover the overlap.
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  }))).catch((error) => { pending = null; throw error; });
  return pending;
}

/** A node-postgres Pool, or anything with the same query(text, params). */
export function fromPool(pool) {
  return { query: (text, params) => pool.query(text, params) };
}

/** A PGlite database, as the tests open one. */
export function fromPglite(db) {
  return {
    query: (text, params) => db.query(text, params),
    exec: (sql) => db.exec(sql),
  };
}
