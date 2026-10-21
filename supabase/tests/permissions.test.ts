import { describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  draftForReview,
  makeItem,
  seedTeam,
  statusOf,
  withDb,
} from './helpers';

// Step 1 "done when" (spec Section 11): the right people can sign in, someone off the list
// is refused, and neither creatives nor the op_* functions can approve.

describe.skipIf(!DATABASE_URL)('sign-in allow-list', () => {
  it('gives Nads director, the creatorflow.com.au domain and Janith creative', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const { rows } = await db.q(
        'select id, role, drive_folder_id from profiles order by email',
      );
      const byId = new Map(rows.map((r) => [r.id, r]));

      expect(byId.get(team.nads).role).toBe('director');
      expect(byId.get(team.ayesha).role).toBe('creative');
      expect(byId.get(team.achintha).role).toBe('creative');
      expect(byId.get(team.janith).role).toBe('creative');
      // Person folders come from settings, keyed by email.
      expect(byId.get(team.ayesha).drive_folder_id).toBe('1XqZPRPgT45fJpLW2x40Es-HengDzqEYh');
    }));

  it('refuses anyone off the list', () =>
    withDb(async (db) => {
      await db.as('operator');
      const gmail = await db.fails(`insert into auth.users (email) values ('someone@gmail.com')`);
      expect(gmail).toMatch(/not on the sign-in allow-list/);

      // An address on roar.global other than Janith's is not covered by his entry.
      const roar = await db.fails(`insert into auth.users (email) values ('someone@roar.global')`);
      expect(roar).toMatch(/not on the sign-in allow-list/);
    }));

  it('locks out a leftover account once its domain is taken off the list', () =>
    withDb(async (db) => {
      await db.as('operator');
      await db.q(`insert into allowed_signins (kind, value) values ('domain', 'example.com')`);
      const { id } = await db.one(`insert into auth.users (email) values ('old@example.com') returning id`);
      await db.q(`delete from allowed_signins where value = 'example.com'`);

      await db.as({ user: id });
      const { ensure_profile } = await db.one('select ensure_profile()');
      expect(ensure_profile).toBeNull();
    }));

  it('does not let the app roles probe the allow-list', () =>
    withDb(async (db) => {
      await db.as('anon');
      expect(await db.fails(`select signin_role_for('x@creatorflow.com.au')`)).toMatch(/permission denied/);
    }));
});

describe.skipIf(!DATABASE_URL)('only a director can approve', () => {
  it('refuses a creative, even on their own item', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });
      await draftForReview(db, item);

      await db.as({ user: team.ayesha });
      const err = await db.fails(
        `insert into approvals (item_id, kind, decision) values ($1, 'copy', 'approved')`,
        [item],
      );
      expect(err).toMatch(/row-level security|only a director/);
      expect(await statusOf(db, item)).toEqual({ status: 'your_review', review_kind: 'copy' });
    }));

  it('refuses the Operator (no auth.uid) and the service role', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.janith });
      await draftForReview(db, item);

      for (const actor of ['operator', 'service'] as const) {
        await db.as(actor);
        const err = await db.fails(
          `insert into approvals (item_id, kind, decision, decided_by) values ($1, 'copy', 'approved', $2)`,
          [item, team.nads],
        );
        expect(err, actor).toMatch(/only a director/);
      }
      expect(await statusOf(db, item)).toEqual({ status: 'your_review', review_kind: 'copy' });
    }));

  it('stamps decided_by server-side and moves the item on', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.janith });
      const versionId = await draftForReview(db, item);

      await db.as({ user: team.nads });
      // A forged decided_by is overwritten with the caller.
      await db.q(
        `insert into approvals (item_id, kind, decision, decided_by) values ($1, 'copy', 'approved', $2)`,
        [item, team.janith],
      );

      await db.as('operator');
      const approval = await db.one('select decided_by, version_id from approvals where item_id = $1', [item]);
      expect(approval).toEqual({ decided_by: team.nads, version_id: versionId });

      const row = await db.one(
        'select status, review_kind, approved_copy, approved_version_id from content_items where id = $1',
        [item],
      );
      expect(row).toEqual({
        status: 'in_production',
        review_kind: null,
        approved_copy: 'Slide 1: synthetic copy',
        approved_version_id: versionId,
      });
    }));

  it('sends an unassigned (Operator-built) item straight to Ready on copy approval', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { channels: ['email'] });
      await draftForReview(db, item);

      await db.as({ user: team.nads });
      await db.q(`insert into approvals (item_id, kind, decision) values ($1, 'copy', 'approved')`, [item]);
      expect((await statusOf(db, item)).status).toBe('ready');
    }));

  it('refuses an approval for the wrong kind of review', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });
      await draftForReview(db, item);

      await db.as({ user: team.nads });
      const err = await db.fails(
        `insert into approvals (item_id, kind, decision) values ($1, 'creative', 'approved')`,
        [item],
      );
      expect(err).toMatch(/not waiting for creative review/);
    }));

  it('keeps approvals append-only, even for Nads', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });
      await draftForReview(db, item);
      await db.as({ user: team.nads });
      await db.q(`insert into approvals (item_id, kind, decision) values ($1, 'copy', 'approved')`, [item]);

      await db.as('operator');
      expect(await db.fails(`update approvals set decision = 'changes_requested'`)).toMatch(/cannot be changed/);
      expect(await db.fails(`delete from approvals`)).toMatch(/cannot be changed/);
    }));
});

describe.skipIf(!DATABASE_URL)('nothing but an approval leaves Your review', () => {
  it('refuses a direct status change by the Operator or the service role', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });
      await draftForReview(db, item);

      for (const actor of ['operator', 'service'] as const) {
        await db.as(actor);
        const err = await db.fails(`update content_items set status = 'ready' where id = $1`, [item]);
        expect(err, actor).toMatch(/only an approval/);
      }
    }));

  it('refuses Nads dragging it on, but lets him block or cancel it', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });
      await draftForReview(db, item);

      await db.as({ user: team.nads });
      expect(await db.fails(`update content_items set status = 'in_production' where id = $1`, [item])).toMatch(
        /only an approval/,
      );
      await db.q(
        `update content_items set status = 'blocked', blocked_reason = 'Waiting on legal' where id = $1`,
        [item],
      );
      expect(await statusOf(db, item)).toEqual({ status: 'blocked', review_kind: null });
    }));

  it('gives creatives no write access to items at all', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });

      await db.as({ user: team.ayesha });
      const { rowCount } = await db.q(
        `update content_items set title = 'Mine now', delivery_due = '2030-01-01' where id = $1`,
        [item],
      );
      expect(rowCount).toBe(0);
      // But they can read the whole plan.
      const { rows } = await db.q('select id from content_items');
      expect(rows.map((r) => r.id)).toContain(item);
    }));

  it('runs every op_* that takes an item against one in Your review without moving it', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });
      await draftForReview(db, item);
      await db.as('operator');

      expect(await db.fails(`select op_save_draft($1, 'Again', '{}'::jsonb, null, '[]'::jsonb)`, [item])).toMatch(
        /only saved in Planned or Drafting/,
      );
      expect(await db.fails(`select op_set_link($1, 'postiz_post', 'https://x.test/p')`, [item])).toMatch(
        /not in a stage/,
      );
      expect(await db.fails(`select op_set_live($1, now(), null)`, [item])).toMatch(/not Ready\/Live/);
      expect(await db.fails(`select op_set_link($1, 'live_url', 'https://x.test')`, [item])).toMatch(
        /unknown link key/,
      );
      await db.q('select op_next_tasks(10)');

      expect(await statusOf(db, item)).toEqual({ status: 'your_review', review_kind: 'copy' });
    }));

  it('does not let signed-in users call any op_* function', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db);

      for (const actor of [{ user: team.nads }, { user: team.ayesha }, 'anon'] as const) {
        await db.as(actor);
        for (const sql of [
          'select op_start_run()',
          'select op_next_tasks(5)',
          `select op_save_draft('${item}', 'x', '{}'::jsonb, null, '[]'::jsonb)`,
          `select op_set_live('${item}', now(), null)`,
        ]) {
          expect(await db.fails(sql), `${JSON.stringify(actor)}: ${sql}`).toMatch(/permission denied/);
        }
      }
    }));
});

describe.skipIf(!DATABASE_URL)('the pipeline', () => {
  it('changes requested on copy goes back to Drafting with a task and a comment', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.ayesha });
      await draftForReview(db, item);

      await db.as({ user: team.nads });
      await db.q(
        `insert into approvals (item_id, kind, decision, comment) values ($1, 'copy', 'changes_requested', 'Shorter hook')`,
        [item],
      );

      expect((await statusOf(db, item)).status).toBe('drafting');
      await db.as('operator');
      const task = await db.one(`select kind, status, request from operator_tasks where item_id = $1`, [item]);
      expect(task).toEqual({ kind: 'draft', status: 'queued', request: 'Changes requested: Shorter hook' });
      const comment = await db.one(`select author_id, body from comments where item_id = $1`, [item]);
      expect(comment).toEqual({ author_id: team.nads, body: 'Shorter hook' });

      // Ayesha is the assignee, so the feedback reaches her.
      const recipient = await db.one(`select profile_id from comment_recipients`);
      expect(recipient.profile_id).toBe(team.ayesha);
    }));

  it('an upload on an item in production goes to creative review; approval makes it final and Ready', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.janith });
      await draftForReview(db, item);
      await db.as({ user: team.nads });
      await db.q(`insert into approvals (item_id, kind, decision) values ($1, 'copy', 'approved')`, [item]);

      await db.as({ user: team.janith });
      await db.q(
        `insert into assets (item_id, drive_file_id, file_name, uploaded_by) values ($1, 'drive-file-1', 'v1.png', $2)`,
        [item, team.janith],
      );
      expect(await statusOf(db, item)).toEqual({ status: 'your_review', review_kind: 'creative' });

      await db.as({ user: team.nads });
      await db.q(`insert into approvals (item_id, kind, decision) values ($1, 'creative', 'approved')`, [item]);

      expect((await statusOf(db, item)).status).toBe('ready');
      await db.as('operator');
      expect(await db.one(`select version, is_final from assets where item_id = $1`, [item])).toEqual({
        version: 1,
        is_final: true,
      });
    }));

  it('refuses a creative uploading to someone else\'s item', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { assignee: team.janith });

      await db.as({ user: team.ayesha });
      const err = await db.fails(
        `insert into assets (item_id, drive_file_id, file_name, uploaded_by) values ($1, 'f', 'x.png', $2)`,
        [item, team.ayesha],
      );
      expect(err).toMatch(/row-level security/);
    }));

  it('Ready → Live only through op_set_live', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const item = await makeItem(db, { channels: ['email'] });
      await draftForReview(db, item);
      await db.as({ user: team.nads });
      await db.q(`insert into approvals (item_id, kind, decision) values ($1, 'copy', 'approved')`, [item]);

      await db.as('operator');
      await db.q(`select op_set_link($1, 'klaviyo_campaign', 'https://www.klaviyo.com/campaign/1')`, [item]);
      await db.q(`select op_set_live($1, '2026-11-05T09:00:00+11:00', null)`, [item]);
      const row = await db.one(`select status, links from content_items where id = $1`, [item]);
      expect(row.status).toBe('live');
      expect(row.links.klaviyo_campaign).toBe('https://www.klaviyo.com/campaign/1');
      expect(row.links.scheduled_at).toBeTruthy();
    }));

  it('op_next_tasks queues drafting once an item is in range, claims it and starts Drafting', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      // 7 days ahead for social: due tomorrow is in range, due in 30 days is not.
      const soon = await makeItem(db, {
        assignee: team.ayesha,
        delivery_due: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
      });
      const later = await makeItem(db, {
        assignee: team.ayesha,
        delivery_due: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
      });

      await db.as('operator');
      const { rows } = await db.q('select * from op_next_tasks(10)');
      expect(rows.map((r) => r.item_id)).toEqual([soon]);
      expect(rows[0].status).toBe('claimed');
      expect((await statusOf(db, soon)).status).toBe('drafting');
      expect((await statusOf(db, later)).status).toBe('planned');

      // A second pass doesn't queue it again.
      const again = await db.q('select * from op_next_tasks(10)');
      expect(again.rows).toHaveLength(0);
    }));

  it('records Operator work in the audit log as the operator', () =>
    withDb(async (db) => {
      const item = await makeItem(db);
      await draftForReview(db, item);

      await db.as('operator');
      const { rows } = await db.q(
        `select actor, action from audit_log where entity = 'content_items' and entity_id = $1 and action = 'update'`,
        [item],
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.actor === 'operator')).toBe(true);
    }));
});
