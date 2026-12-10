'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';

type Result = { ok: true } | { ok: false; error: string };

/** Every settings table is director-only under RLS; this turns "0 rows" into a message. */
async function director() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase, user: null, error: 'Not signed in.' as const };
  const { data: me } = await supabase.from('profiles').select('role, email').eq('id', user.id).single();
  if (me?.role !== 'director') return { supabase, user: null, error: 'Only Nads can change settings.' as const };
  return { supabase, user: { id: user.id, email: me.email as string }, error: null };
}

function done(): Result {
  revalidatePath('/settings');
  return { ok: true };
}

const driveId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{10,}$/, 'That doesn’t look like a Drive folder id.')
  .nullable();

// ---------------------------------------------------------------- people

const personSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(['director', 'creative']),
  active: z.boolean(),
  slack_user_id: z.string().trim().regex(/^[UW][A-Z0-9]{5,}$/, 'Slack ids look like U01ABCDEF.').nullable(),
  drive_folder_id: driveId,
});

export async function updatePerson(input: z.infer<typeof personSchema>): Promise<Result> {
  const parsed = personSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the fields.' };

  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };

  // Nobody can lock Kurama out of its only director by accident.
  if (parsed.data.id === user.id && (parsed.data.role !== 'director' || !parsed.data.active)) {
    return { ok: false, error: 'You can’t remove your own director role or deactivate yourself.' };
  }

  const { id, ...fields } = parsed.data;
  const { data: updated, error: updateError } = await supabase
    .from('profiles')
    .update(fields)
    .eq('id', id)
    .select('email');
  if (updateError) return { ok: false, error: updateError.message };
  if (!updated?.length) return { ok: false, error: 'Person not found.' };

  // Keep the by-email folder map in step, so a re-created account gets the same folder.
  const { data: drive } = await supabase.from('settings').select('value').eq('key', 'drive').single();
  if (drive) {
    const value = drive.value as { person_folders?: Record<string, string> };
    const folders = { ...(value.person_folders ?? {}) };
    if (fields.drive_folder_id) folders[updated[0].email] = fields.drive_folder_id;
    else delete folders[updated[0].email];
    await supabase.from('settings').update({ value: { ...value, person_folders: folders } }).eq('key', 'drive');
  }

  return done();
}

// ---------------------------------------------------------------- allow-list

const allowSchema = z.object({
  kind: z.enum(['domain', 'email']),
  value: z.string().trim().toLowerCase().min(3).max(200),
  default_role: z.enum(['director', 'creative']),
});

export async function addAllowed(input: z.infer<typeof allowSchema>): Promise<Result> {
  const parsed = allowSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Enter a domain (example.com) or an email.' };
  const { kind, value } = parsed.data;
  if (kind === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return { ok: false, error: 'That isn’t an email address.' };
  if (kind === 'domain' && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) return { ok: false, error: 'Enter just the domain, like creatorflow.com.au.' };

  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };

  const { error: insertError } = await supabase.from('allowed_signins').insert(parsed.data);
  if (insertError) return { ok: false, error: insertError.code === '23505' ? 'Already on the list.' : insertError.message };
  return done();
}

export async function removeAllowed(id: string): Promise<Result> {
  if (!z.string().uuid().safeParse(id).success) return { ok: false, error: 'Invalid entry.' };
  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };

  const { data: row } = await supabase.from('allowed_signins').select('kind, value').eq('id', id).single();
  if (row && row.kind === 'email' && row.value === user.email) {
    return { ok: false, error: 'You can’t remove your own sign-in.' };
  }

  const { error: deleteError } = await supabase.from('allowed_signins').delete().eq('id', id);
  if (deleteError) return { ok: false, error: deleteError.message };
  return done();
}

// ---------------------------------------------------------------- reminders

export async function setReminderEnabled(key: string, enabled: boolean): Promise<Result> {
  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };
  const { data, error: updateError } = await supabase
    .from('reminder_rules')
    .update({ enabled })
    .eq('key', key)
    .select('id');
  if (updateError) return { ok: false, error: updateError.message };
  if (!data?.length) return { ok: false, error: 'Unknown reminder.' };
  return done();
}

export async function setSlackChannel(channel: string): Promise<Result> {
  const value = channel.trim().replace(/^#/, '');
  if (!/^[a-z0-9_-]{1,80}$/.test(value)) return { ok: false, error: 'Channel names are lowercase, like marketing-creative.' };
  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };
  const { error: upsertError } = await supabase.from('settings').upsert({ key: 'slack', value: { channel: value } });
  if (upsertError) return { ok: false, error: upsertError.message };
  return done();
}

// ---------------------------------------------------------------- recurring items

const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

const recurringSchema = z.object({
  id: z.string().uuid().nullable(),
  title: z.string().trim().min(1).max(200),
  pillar_id: z.string().uuid().nullable(),
  format: z.string().trim().min(1).max(40),
  channels: z.array(z.string().trim().min(1).max(40)).max(10),
  days: z.array(z.enum(DAYS)).min(1, 'Pick at least one day.'),
  publish_time: z.string().regex(/^\d{2}:\d{2}$/),
  lead_days: z.number().int().min(0).max(30),
  assignee_id: z.string().uuid().nullable(),
});

export async function saveRecurring(input: z.infer<typeof recurringSchema>): Promise<Result> {
  const parsed = recurringSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the fields.' };
  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };

  const { id, days, ...rest } = parsed.data;
  const ordered = DAYS.filter((d) => days.includes(d));
  const row = { ...rest, rrule: `FREQ=WEEKLY;BYDAY=${ordered.join(',')}` };

  const { error: saveError } = id
    ? await supabase.from('recurring_items').update(row).eq('id', id)
    : await supabase.from('recurring_items').insert(row);
  if (saveError) return { ok: false, error: saveError.message };
  return done();
}

export async function setRecurringActive(id: string, active: boolean): Promise<Result> {
  if (!z.string().uuid().safeParse(id).success) return { ok: false, error: 'Invalid item.' };
  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };
  const { error: updateError } = await supabase.from('recurring_items').update({ active }).eq('id', id);
  if (updateError) return { ok: false, error: updateError.message };
  return done();
}

// ---------------------------------------------------------------- Drive

const driveSchema = z.object({ root_folder_id: driveId.unwrap(), claude_folder_id: driveId });

export async function saveDriveFolders(input: z.infer<typeof driveSchema>): Promise<Result> {
  const parsed = driveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the folder ids.' };
  const { supabase, user, error } = await director();
  if (!user) return { ok: false, error };

  const { data: drive } = await supabase.from('settings').select('value').eq('key', 'drive').single();
  const value = { ...((drive?.value as object) ?? {}), ...parsed.data };
  const { error: upsertError } = await supabase.from('settings').upsert({ key: 'drive', value });
  if (upsertError) return { ok: false, error: upsertError.message };
  return done();
}
