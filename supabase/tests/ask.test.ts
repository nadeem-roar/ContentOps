import { describe, expect, it } from 'vitest';
import { DATABASE_URL, makeItem, seedTeam, withDb, type Db } from './helpers';

// The Ask box (spec Section 4): Nads files requests, Claude answers through op_*, and a
// reply from Nads on a finished request puts it back in the queue.

async function fileAsk(db: Db, nads: string, request = 'Suggest three TOF angles', itemId: string | null = null) {
  await db.as({ user: nads });
  const { id } = await db.one(
    `insert into operator_tasks (kind, status, request, item_id, created_by)
     values ('ask', 'queued', $1, $2, $3) returning id`,
    [request, itemId, nads],
  );
  return id as string;
}

async function taskStatus(db: Db, taskId: string) {
  await db.as('operator');
  return db.one<{ status: string; question: string | null; finished_at: string | null }>(
    'select status, question, finished_at from operator_tasks where id = $1',
    [taskId],
  );
}

describe.skipIf(!DATABASE_URL)('Ask box', () => {
  it('lets Nads file an ask, linked to an item or not', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const itemId = await makeItem(db);
      await fileAsk(db, team.nads);
      await fileAsk(db, team.nads, 'Tighten the hook', itemId);

      await db.as({ user: team.nads });
      const { rows } = await db.q(`select item_id from operator_tasks where kind = 'ask' order by created_at`);
      expect(rows).toHaveLength(2);
    }));

  it('refuses asks from creatives, empty asks, and other task kinds from the app', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);

      await db.as({ user: team.ayesha });
      expect(
        await db.fails(
          `insert into operator_tasks (kind, status, request, created_by) values ('ask', 'queued', 'hi', $1)`,
          [team.ayesha],
        ),
      ).toMatch(/row-level security/);

      await db.as({ user: team.nads });
      expect(
        await db.fails(
          `insert into operator_tasks (kind, status, request, created_by) values ('ask', 'queued', '   ', $1)`,
          [team.nads],
        ),
      ).toMatch(/ask_has_request/);
      expect(
        await db.fails(
          `insert into operator_tasks (kind, status, request, created_by) values ('draft', 'queued', 'x', $1)`,
          [team.nads],
        ),
      ).toMatch(/row-level security/);
    }));

  it('hides asks and their threads from creatives', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const taskId = await fileAsk(db, team.nads);
      await db.as('operator');
      await db.q(`select op_reply($1, 'Here are three angles')`, [taskId]);

      await db.as({ user: team.janith });
      expect((await db.q('select id from operator_tasks')).rowCount).toBe(0);
      expect((await db.q('select id from task_messages')).rowCount).toBe(0);
      expect(
        await db.fails(`insert into task_messages (task_id, body, author_id) values ($1, 'hi', $2)`, [
          taskId,
          team.janith,
        ]),
      ).toMatch(/row-level security/);
    }));

  it('lets Nads post only as himself, never as Claude', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const taskId = await fileAsk(db, team.nads);

      await db.as({ user: team.nads });
      expect(
        await db.fails(`insert into task_messages (task_id, body, author_operator) values ($1, 'fake', true)`, [taskId]),
      ).toMatch(/row-level security/);
      expect(
        await db.fails(`insert into task_messages (task_id, body, author_id) values ($1, 'as Ayesha', $2)`, [
          taskId,
          team.ayesha,
        ]),
      ).toMatch(/row-level security/);
    }));

  it('keeps Nads out of the Operator’s own draft-task threads', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const itemId = await makeItem(db);
      await db.as('operator');
      const { id: draftTask } = await db.one(
        `insert into operator_tasks (kind, item_id, request) values ('draft', $1, 'Draft copy') returning id`,
        [itemId],
      );

      await db.as({ user: team.nads });
      expect(
        await db.fails(`insert into task_messages (task_id, body, author_id) values ($1, 'hi', $2)`, [
          draftTask,
          team.nads,
        ]),
      ).toMatch(/row-level security/);
    }));

  it('puts a finished ask back in the queue when Nads replies', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const taskId = await fileAsk(db, team.nads);

      // Claude claims it and asks a question.
      await db.as('operator');
      const claimed = await db.q('select id from op_next_tasks(10)');
      expect(claimed.rows.map((r) => r.id)).toContain(taskId);
      await db.q(`select op_complete_task($1, 'needs_nads', null, 'Which month?')`, [taskId]);
      expect((await taskStatus(db, taskId)).status).toBe('needs_nads');

      await db.as({ user: team.nads });
      expect((await db.one('select my_waiting_asks() as n')).n).toBe(1);
      await db.q(`insert into task_messages (task_id, body, author_id) values ($1, 'November', $2)`, [
        taskId,
        team.nads,
      ]);
      expect((await db.one('select my_waiting_asks() as n')).n).toBe(0);

      const after = await taskStatus(db, taskId);
      expect(after.status).toBe('queued');
      expect(after.question).toBeNull();
      expect(after.finished_at).toBeNull();

      // Claude's own reply doesn't re-queue anything.
      await db.as('operator');
      await db.q('select op_next_tasks(10)');
      await db.q(`select op_reply($1, 'Done, see attached')`, [taskId]);
      await db.q(`select op_complete_task($1, 'done', 'Sent the November numbers')`, [taskId]);
      await db.q(`select op_reply($1, 'One more note')`, [taskId]);
      expect((await taskStatus(db, taskId)).status).toBe('done');

      const { n } = await db.one(
        `select count(*)::int as n from audit_log where action = 'ask_reopened' and entity_id = $1`,
        [taskId],
      );
      expect(n).toBe(1);
    }));

  it('leaves a claimed ask alone when Nads adds to it', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const taskId = await fileAsk(db, team.nads);
      await db.as('operator');
      await db.q('select op_next_tasks(10)');

      await db.as({ user: team.nads });
      await db.q(`insert into task_messages (task_id, body, author_id) values ($1, 'Also check TikTok', $2)`, [
        taskId,
        team.nads,
      ]);
      expect((await taskStatus(db, taskId)).status).toBe('claimed');
    }));

  it('does not let signed-in users call the reopen trigger function directly', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      await db.as({ user: team.nads });
      expect(await db.fails('select reopen_ask_on_reply()')).toMatch(/permission denied|trigger functions/);
    }));
});
