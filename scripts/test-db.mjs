#!/usr/bin/env node
// Runs the database tests against a throwaway Postgres in Docker.
//
//   npm run test:db
//
// Starts postgres:15, applies supabase/tests/bootstrap.sql (a stand-in for Supabase's auth
// schema and API roles) and then every file in supabase/migrations in order, runs the
// *.db.test.ts files with TEST_DATABASE_URL set, and removes the container either way.
// Nothing here touches a real Supabase project.

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const NAME = 'kurama-test-db';
const PORT = process.env.TEST_DB_PORT ?? '54329';
const PASSWORD = 'kurama-test-only';
const URL = `postgres://postgres:${PASSWORD}@127.0.0.1:${PORT}/postgres`;

function docker(...args) {
  return spawnSync('docker', args, { encoding: 'utf8' });
}

function stop() {
  docker('rm', '-f', NAME);
}

async function waitForPostgres() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const client = new pg.Client({ connectionString: URL });
    try {
      await client.connect();
      await client.query('select 1');
      await client.end();
      return;
    } catch {
      await client.end().catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('Postgres did not become ready in 30s');
}

async function applySql() {
  const root = process.cwd();
  const migrationsDir = path.join(root, 'supabase', 'migrations');
  const files = [
    path.join(root, 'supabase', 'tests', 'bootstrap.sql'),
    ...readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => path.join(migrationsDir, f)),
  ];

  const client = new pg.Client({ connectionString: URL });
  await client.connect();
  try {
    for (const file of files) {
      try {
        await client.query(readFileSync(file, 'utf8'));
      } catch (err) {
        throw new Error(`${path.relative(root, file)}: ${err.message}`);
      }
    }
  } finally {
    await client.end();
  }
}

stop();
const started = docker(
  'run', '-d', '--name', NAME,
  '-e', `POSTGRES_PASSWORD=${PASSWORD}`,
  '-p', `127.0.0.1:${PORT}:5432`,
  'postgres:15',
);
if (started.status !== 0) {
  console.error(started.stderr);
  process.exit(1);
}

let code = 1;
try {
  await waitForPostgres();
  await applySql();
  const run = spawnSync('npx', ['vitest', 'run', 'supabase/tests'], {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, TEST_DATABASE_URL: URL },
  });
  code = run.status ?? 1;
} catch (err) {
  console.error(err.message);
} finally {
  if (!process.env.KEEP_TEST_DB) stop();
}
process.exit(code);
