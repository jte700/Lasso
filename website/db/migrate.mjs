// Brings the accounts database up to date: every file in migrations/ not yet
// recorded in schema_migrations runs, in name order, each in one transaction.
//
//   cd website && npm install
//   DATABASE_URL=postgres://… npm run migrate
//
// Run it before deploying code that needs a new migration. It never runs on
// its own: a preview deployment must not change the production database.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const NAME = /^\d{3}_[a-z0-9_]+\.sql$/;

/** Applies what `db` (anything with exec(sql) and query(text)) has not had yet. Returns the names applied. */
export async function migrate(db, folder = MIGRATIONS) {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.query('SELECT name FROM schema_migrations')).rows.map((row) => row.name));
  const applied = [];
  for (const name of fs.readdirSync(folder).filter((file) => NAME.test(file)).sort()) {
    if (done.has(name)) continue;
    const sql = fs.readFileSync(path.join(folder, name), 'utf8');
    // One simple query: BEGIN to COMMIT runs on one connection, and a failure leaves nothing behind.
    await db.exec(`BEGIN;\n${sql}\n;INSERT INTO schema_migrations (name) VALUES ('${name}');\nCOMMIT;`);
    applied.push(name);
  }
  return applied;
}

async function main() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) {
    console.error('Set DATABASE_URL to the accounts database first.');
    process.exit(1);
  }
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const applied = await migrate({ exec: (sql) => client.query(sql), query: (text, params) => client.query(text, params) });
    console.log(applied.length ? `Applied ${applied.join(', ')}.` : 'Already up to date.');
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
