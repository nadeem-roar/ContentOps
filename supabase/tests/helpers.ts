import pg from 'pg';

export const DATABASE_URL = process.env.TEST_DATABASE_URL;

/** Who a statement runs as. Mirrors how each caller reaches the real database. */
export type Actor =
  | { user: string } // a signed-in person: role authenticated, JWT sub = their id
  | 'anon'
  | 'operator' // Claude via the Supabase connector: postgres, no JWT
  | 'service'; // the app's crons: service_role, no JWT

export interface Db {
  as(actor: Actor): Promise<void>;
  /** Runs one statement in a savepoint, so a refused statement doesn't end the test. */
  q<T extends pg.QueryResultRow = any>(sql: string, params?: unknown[]): Promise<pg.QueryResult<T>>;
  /** Returns the error message, or null if the statement succeeded. */
  fails(sql: string, params?: unknown[]): Promise<string | null>;
  one<T = any>(sql: string, params?: unknown[]): Promise<T>;
}

/**
 * Runs `fn` in a transaction that is always rolled back, so every test starts from the
 * migrated database and nothing leaks between tests.
 */
export async function withDb(fn: (db: Db) => Promise<void>): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  let savepoint = 0;

  const db: Db = {
    async as(actor) {
      await client.query('reset role');
      const claims = typeof actor === 'object' ? JSON.stringify({ sub: actor.user, role: 'authenticated' }) : '';
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
      if (typeof actor === 'object') await client.query('set local role authenticated');
      if (actor === 'anon') await client.query('set local role anon');
      if (actor === 'service') await client.query('set local role service_role');
    },
    async q(sql, params) {
      const name = `sp${++savepoint}`;
      await client.query(`savepoint ${name}`);
      try {
        const result = await client.query(sql, params as any[]);
        await client.query(`release savepoint ${name}`);
        return result;
      } catch (err) {
        await client.query(`rollback to savepoint ${name}`);
        throw err;
      }
    },
    async fails(sql, params) {
      try {
        await db.q(sql, params);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    async one(sql, params) {
      const { rows } = await db.q(sql, params);
      return rows[0];
    },
  };

  await client.query('begin');
  try {
    await fn(db);
  } finally {
    await client.query('rollback').catch(() => {});
    await client.end();
  }
}

/** Synthetic team, created through auth.users so the sign-in trigger runs for real. */
export async function seedTeam(db: Db) {
  await db.as('operator');
  const make = async (email: string, name: string) =>
    (
      await db.one<{ id: string }>(
        `insert into auth.users (email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id`,
        [email, name],
      )
    ).id;

  return {
    nads: await make('nadeem@creatorflow.com.au', 'Nads'),
    ayesha: await make('ayesha.w@creatorflow.com.au', 'Ayesha'),
    achintha: await make('achintha@creatorflow.com.au', 'Achintha'),
    janith: await make('janith@roar.global', 'Janith'),
  };
}

export type Team = Awaited<ReturnType<typeof seedTeam>>;

/** A content item created as the Operator would see it, bypassing the app. */
export async function makeItem(
  db: Db,
  fields: { title?: string; assignee?: string | null; channels?: string[]; delivery_due?: string } = {},
): Promise<string> {
  await db.as('operator');
  const row = await db.one<{ id: string }>(
    `insert into content_items (title, assignee_id, channels, delivery_due, format)
     values ($1, $2, $3, $4::date, 'carousel') returning id`,
    [
      fields.title ?? 'Synthetic carousel',
      fields.assignee ?? null,
      fields.channels ?? ['instagram'],
      fields.delivery_due ?? null,
    ],
  );
  return row.id;
}

/** Puts an item in Your review (copy) the way the Operator does: a saved draft. */
export async function draftForReview(db: Db, itemId: string): Promise<string> {
  await db.as('operator');
  const { op_save_draft } = await db.one(
    `select op_save_draft($1, 'Slide 1: synthetic copy', '{"caption": "test"}'::jsonb, 'Brief', '[]'::jsonb)`,
    [itemId],
  );
  return op_save_draft;
}

export async function statusOf(db: Db, itemId: string) {
  await db.as('operator');
  return db.one<{ status: string; review_kind: string | null }>(
    'select status, review_kind from content_items where id = $1',
    [itemId],
  );
}
