import { describe, expect, it } from 'vitest';
import { DATABASE_URL, makeItem, seedTeam, withDb, type Db } from './helpers';

// Step 2 (spec Section 11): reminders, recurring items, Drive sync flags and the sheet
// import. The crons only move what these functions decide; the rules are tested here.

// A fixed clock: Wednesday 10 Dec 2026, 10:00 in Sydney.
const NOW = '2026-12-09T23:00:00Z';
const TODAY = '2026-12-10';

function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function notifications(db: Db) {
  await db.as('operator');
  const { rows } = await db.q(
    `select r.key, n.item_id, n.to_profile_id, n.to_channel, n.body, n.status
     from notifications n join reminder_rules r on r.id = n.rule_id order by n.created_at`,
  );
  return rows;
}

async function queue(db: Db, now = NOW) {
  await db.as('service');
  return (await db.one('select queue_due_reminders($1::timestamptz) as n', [now])).n as number;
}

describe.skipIf(!DATABASE_URL)('reminders', () => {
  it('queues an assigned reminder with the brief link, once', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const itemId = await makeItem(db, { title: 'Concierge carousel', assignee: team.ayesha, delivery_due: addDays(TODAY, 5) });

      const rows = await notifications(db);
      expect(rows).toHaveLength(1);
      expect(rows[0].key).toBe('assigned');
      expect(rows[0].to_profile_id).toBe(team.ayesha);
      expect(rows[0].body).toContain('Hey Ayesha');
      expect(rows[0].body).toContain('*Concierge carousel*');
      expect(rows[0].body).toContain(`https://contentops-acd1.roarai.app/items/${itemId}`);

      // Touching the item without changing the assignee queues nothing new.
      await db.q(`update content_items set brief = 'x' where id = $1`, [itemId]);
      expect(await notifications(db)).toHaveLength(1);

      // Reassigning does.
      await db.q(`update content_items set assignee_id = $2 where id = $1`, [itemId, team.janith]);
      const after = await notifications(db);
      expect(after).toHaveLength(2);
      expect(after[1].to_profile_id).toBe(team.janith);
    }));

  it('queues due-in-3-days only when nothing is uploaded, and due-tomorrow', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const noUpload = await makeItem(db, { title: 'No upload yet', assignee: team.ayesha, delivery_due: addDays(TODAY, 3) });
      const uploaded = await makeItem(db, { title: 'Already uploaded', assignee: team.ayesha, delivery_due: addDays(TODAY, 3) });
      const tomorrow = await makeItem(db, { title: 'Due tomorrow', assignee: team.achintha, delivery_due: addDays(TODAY, 1) });
      await db.as('operator');
      await db.q(`insert into assets (item_id, file_name, web_view_link) values ($1, 'a.png', 'https://example.com/a')`, [uploaded]);
      await db.q('delete from notifications');

      expect(await queue(db)).toBe(2);
      const rows = await notifications(db);
      expect(rows.map((r) => [r.key, r.item_id]).sort()).toEqual(
        [['due_1d', tomorrow], ['due_3d', noUpload]].sort(),
      );

      // A second run in the same window queues nothing.
      expect(await queue(db)).toBe(0);
    }));

  it('chases overdue work once, but not old work, and skips delivered items', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const late = await makeItem(db, { title: 'Late', assignee: team.janith, delivery_due: addDays(TODAY, -2) });
      await makeItem(db, { title: 'Ancient', assignee: team.janith, delivery_due: addDays(TODAY, -30) });
      const live = await makeItem(db, { title: 'Done already', assignee: team.janith, delivery_due: addDays(TODAY, -1) });
      await db.as('operator');
      await db.q(`update content_items set status = 'live' where id = $1`, [live]);
      await db.q('delete from notifications');

      expect(await queue(db)).toBe(1);
      const rows = await notifications(db);
      expect(rows[0].key).toBe('overdue');
      expect(rows[0].item_id).toBe(late);
      expect(await queue(db)).toBe(0);
    }));

  it('respects a rule switched off', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      await db.as('operator');
      await db.q(`update reminder_rules set enabled = false where key = 'assigned'`);
      await makeItem(db, { assignee: team.ayesha });
      expect(await notifications(db)).toHaveLength(0);
    }));

  it('sends creative feedback to the assignee with an excerpt', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const itemId = await makeItem(db, { title: 'Reel', assignee: team.achintha });
      await db.as('operator');
      await db.q(`update content_items set status = 'in_production' where id = $1`, [itemId]);
      await db.q(`insert into assets (item_id, file_name, web_view_link) values ($1, 'v1.mp4', 'https://example.com/v1')`, [itemId]);
      await db.q('delete from notifications');

      await db.as({ user: team.nads });
      await db.q(
        `insert into approvals (item_id, kind, decision, comment) values ($1, 'creative', 'changes_requested', 'Tighten   the first 3 seconds')`,
        [itemId],
      );

      const rows = await notifications(db);
      expect(rows).toHaveLength(1);
      expect(rows[0].key).toBe('changes');
      expect(rows[0].to_profile_id).toBe(team.achintha);
      expect(rows[0].body).toContain('"Tighten the first 3 seconds"');
    }));

  it('posts the Monday summary to the channel once, from 9:00 Colombo', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      // Monday 14 Dec 2026. 9:00 Colombo is 03:30 UTC.
      await makeItem(db, { assignee: team.ayesha, delivery_due: '2026-12-15' });
      await makeItem(db, { assignee: team.ayesha, delivery_due: '2026-12-16' });
      await makeItem(db, { assignee: team.janith, delivery_due: '2026-12-18' });
      await db.as('operator');
      await db.q('delete from notifications');

      await queue(db, '2026-12-14T03:00:00Z'); // 8:30 in Colombo: too early
      expect((await notifications(db)).filter((r) => r.key === 'monday')).toHaveLength(0);
      await queue(db, '2026-12-14T03:45:00Z');
      await queue(db, '2026-12-14T06:00:00Z');

      const monday = (await notifications(db)).filter((r) => r.key === 'monday');
      expect(monday).toHaveLength(1);
      expect(monday[0].to_channel).toBe('marketing-creative');
      expect(monday[0].body).toContain('This week: 3 deliveries.');
      expect(monday[0].body).toContain('Ayesha 2');
      expect(monday[0].body).toContain('Janith 1');
    }));

  it('expires reminders nobody sent within a day', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      await makeItem(db, { assignee: team.ayesha });
      await db.as('operator');
      await db.q(`update notifications set created_at = now() - interval '2 days'`);
      await queue(db, new Date().toISOString());
      const rows = await notifications(db);
      expect(rows[0].status).toBe('skipped');
    }));
});

describe.skipIf(!DATABASE_URL)('recurring items', () => {
  it('creates each weekly occurrence once, with delivery a business-day lead before', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      await db.as('operator');
      await db.q(
        `insert into recurring_items (title, format, channels, rrule, assignee_id, lead_days)
         values ('Fresh Creator Faces', 'newsletter', '{email}', 'FREQ=WEEKLY;BYDAY=WE', $1, 2)`,
        [team.nads],
      );

      await db.as('service');
      // From Thu 10 Dec 2026 (a Thursday is fine: occurrences start tomorrow).
      expect((await db.one(`select materialize_recurring('2026-12-10', 28) as n`)).n).toBe(4);
      expect((await db.one(`select materialize_recurring('2026-12-10', 28) as n`)).n).toBe(0);

      await db.as('operator');
      const { rows } = await db.q(
        `select title, recurrence_date::text as d, delivery_due::text as due,
                to_char(publish_at at time zone 'Australia/Sydney', 'HH24:MI') as t
         from content_items where recurring_item_id is not null order by recurrence_date`,
      );
      expect(rows.map((r) => r.d)).toEqual(['2026-12-16', '2026-12-23', '2026-12-30', '2027-01-06']);
      expect(rows[0]).toMatchObject({ title: 'Fresh Creator Faces · 16 Dec', due: '2026-12-14', t: '09:00' });
    }));

  it('refuses rules it cannot expand', () =>
    withDb(async (db) => {
      await seedTeam(db);
      await db.as('operator');
      expect(
        await db.fails(`insert into recurring_items (title, format, rrule) values ('x', 'static', 'FREQ=DAILY')`),
      ).toMatch(/rrule_is_weekly/);
    }));
});

describe.skipIf(!DATABASE_URL)('Drive sync flag', () => {
  it('flags an item when its folder path would change', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const itemId = await makeItem(db, { assignee: team.ayesha });
      await db.as('operator');
      await db.q('update content_items set drive_sync_needed = false where id = $1', [itemId]);

      await db.q(`update content_items set brief = 'x' where id = $1`, [itemId]);
      expect((await db.one('select drive_sync_needed from content_items where id = $1', [itemId])).drive_sync_needed).toBe(false);

      await db.q(`update content_items set assignee_id = $2 where id = $1`, [itemId, team.janith]);
      expect((await db.one('select drive_sync_needed from content_items where id = $1', [itemId])).drive_sync_needed).toBe(true);
    }));
});

describe.skipIf(!DATABASE_URL)('sheet import', () => {
  const rows = [
    { source_key: 'DEC:6', tab: 'DEC', row: 6, title: 'Top-Rated Review - Sample Creator', pillar: 'Top-Rated Review - Sample Creator',
      channels: ['instagram'], format: 'static', publish_date: '2026-12-17', status: 'Not Started', assignee: 'Ayesha',
      copy: 'See review tab', caption: 'Your top-rated creator' },
    { source_key: 'OCT:6', tab: 'OCT', row: 6, title: 'Testimonial - Sample Co', pillar: 'Testimonial - Sample Co',
      channels: ['instagram'], format: 'static', publish_date: '2026-10-14', status: 'Done', assignee: 'Ayesha',
      copy: 'Quote card', caption: 'Why brands come back' },
    { source_key: 'DEC:9', tab: 'DEC', row: 9, title: 'Reel: UGC video', pillar: 'Reel: UGC video', format: 'reel',
      publish_date: '2026-12-10', status: 'On Revisions', assignee: 'Nadeem' },
    { source_key: 'DEC:10', tab: 'DEC', row: 10, title: 'Bad status', status: 'Maybe' },
    { source_key: 'DEC:11', tab: 'DEC', row: 11, title: 'Bad person', status: 'Not Started', assignee: 'Someone' },
    { source_key: 'DEC:12', tab: 'DEC', row: 12, title: 'Bad date', status: 'Not Started', publish_date: '17/12' },
    { source_key: 'NOV:rec:1', tab: 'NOV', kind: 'recurring', title: 'Fresh Creator Faces', pillar: 'Fresh Creator Faces',
      format: 'newsletter', channels: ['email'], rrule: 'FREQ=WEEKLY;BYDAY=WE' },
    { source_key: 'TOP-RATED:2', tab: 'TOP-RATED', row: 2, kind: 'reference', raw: { 'Creator Name': 'Sample', Review: 'Great' } },
  ];

  async function runImport(db: Db) {
    await db.as('operator');
    return (await db.one('select op_import_content_rows($1::jsonb) as r', [JSON.stringify(rows)])).r;
  }

  it('imports valid rows, maps statuses and people, and reports the rest', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      const report = await runImport(db);

      expect(report).toMatchObject({ inserted: 3, recurring: 1, references: 1, rejected_count: 3 });
      expect(report.rejected.map((r: any) => r.source_key).sort()).toEqual(['DEC:10', 'DEC:11', 'DEC:12']);
      expect(report.rejected.find((r: any) => r.source_key === 'DEC:10').reason).toMatch(/unknown status/);
      expect(report.rejected.find((r: any) => r.source_key === 'DEC:11').reason).toMatch(/unknown assignee/);

      await db.as('operator');
      const { rows: items } = await db.q(
        `select source_sheet_ref ->> 'key' as k, status, assignee_id, brief, approved_copy, approved_meta,
                (select name from pillars where id = pillar_id) as pillar
         from content_items order by 1`,
      );
      const byKey = Object.fromEntries(items.map((i) => [i.k, i]));
      expect(byKey['DEC:6']).toMatchObject({ status: 'planned', assignee_id: team.ayesha, pillar: 'Top-Rated Review' });
      expect(byKey['DEC:6'].brief).toContain('Caption: Your top-rated creator');
      expect(byKey['OCT:6']).toMatchObject({ status: 'live', approved_copy: 'Quote card', pillar: 'Testimonial' });
      expect(byKey['OCT:6'].approved_meta).toEqual({ caption: 'Why brands come back' });
      expect(byKey['DEC:9']).toMatchObject({ status: 'in_production', assignee_id: team.nads, pillar: 'UGC Video' });

      // The import is quiet: no "assigned" DMs for 40 rows at once.
      expect((await db.one('select count(*)::int as n from notifications')).n).toBe(0);
      expect((await db.one('select count(*)::int as n from reference_rows')).n).toBe(1);
    }));

  it('is safe to re-run and leaves items that have moved on alone', () =>
    withDb(async (db) => {
      await seedTeam(db);
      await runImport(db);
      await db.as('operator');
      await db.q(`update content_items set status = 'drafting' where source_sheet_ref ->> 'key' = 'DEC:6'`);

      const again = await runImport(db);
      expect(again).toMatchObject({ inserted: 0, updated: 0, unchanged: 3 });
      expect((await db.one(`select status from content_items where source_sheet_ref ->> 'key' = 'DEC:6'`)).status).toBe('drafting');
    }));

  it('assigns imported items when the person first signs in', () =>
    withDb(async (db) => {
      await db.as('operator');
      // Only Nads exists so far.
      const { id: nads } = await db.one(`insert into auth.users (email) values ('nadeem@creatorflow.com.au') returning id`);
      const report = await runImport(db);
      expect(report.warnings.some((w: any) => /has not signed in yet/.test(w.warning))).toBe(true);

      const { id: ayesha } = await db.one(`insert into auth.users (email) values ('ayesha.w@creatorflow.com.au') returning id`);
      const { n } = await db.one(`select count(*)::int as n from content_items where assignee_id = $1`, [ayesha]);
      expect(n).toBe(2);
      expect(nads).toBeTruthy();
      // Still quiet.
      expect((await db.one('select count(*)::int as n from notifications')).n).toBe(0);
    }));
});

describe.skipIf(!DATABASE_URL)('Step 2 functions are locked away from the app', () => {
  it('refuses creatives and anon', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      for (const actor of [{ user: team.ayesha }, { user: team.nads }, 'anon'] as const) {
        await db.as(actor);
        expect(await db.fails(`select op_import_content_rows('[]'::jsonb)`)).toMatch(/permission denied/);
        expect(await db.fails('select queue_due_reminders()')).toMatch(/permission denied/);
        expect(await db.fails('select materialize_recurring()')).toMatch(/permission denied/);
        expect(await db.fails(`select enqueue_reminder('assigned', null, null, 'x', 'x')`)).toMatch(/permission denied/);
      }
    }));

  it('hides reference rows from creatives', () =>
    withDb(async (db) => {
      const team = await seedTeam(db);
      await db.as('operator');
      await db.q(`insert into reference_rows (source_key, tab, cells) values ('T:1', 'TOP-RATED', '{}')`);
      await db.as({ user: team.ayesha });
      expect((await db.q('select * from reference_rows')).rowCount).toBe(0);
      await db.as({ user: team.nads });
      expect((await db.q('select * from reference_rows')).rowCount).toBe(1);
    }));
});
