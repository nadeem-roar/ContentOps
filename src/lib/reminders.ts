import type { SupabaseClient } from '@supabase/supabase-js';
import { lookupUserByEmail, postMessage, slackConfigured } from './slack';

export interface SendResult {
  sent: number;
  failed: number;
  skipped: number;
  slack: 'on' | 'off';
}

interface PendingRow {
  id: string;
  body: string;
  to_channel: string | null;
  to: { id: string; email: string; slack_user_id: string | null; active: boolean } | null;
}

/**
 * Sends queued reminders to Slack. Who gets what was decided in the database
 * (queue_due_reminders and the triggers in 0010_reminders.sql); this only delivers.
 *
 * With no bot token it sends nothing and leaves rows pending; the database expires them
 * after a day, so switching Slack on later never floods anyone with stale reminders.
 */
export async function sendPendingReminders(admin: SupabaseClient, limit = 40): Promise<SendResult> {
  if (!slackConfigured()) return { sent: 0, failed: 0, skipped: 0, slack: 'off' };

  const { data, error } = await admin
    .from('notifications')
    .select('id, body, to_channel, to:profiles!notifications_to_profile_id_fkey ( id, email, slack_user_id, active )')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(limit);

  if (error) throw error;
  const result: SendResult = { sent: 0, failed: 0, skipped: 0, slack: 'on' };

  for (const row of (data ?? []) as unknown as PendingRow[]) {
    const mark = (status: 'sent' | 'failed' | 'skipped', err: string | null = null) =>
      admin
        .from('notifications')
        .update({ status, error: err, sent_at: status === 'sent' ? new Date().toISOString() : null })
        .eq('id', row.id);

    try {
      let target = row.to_channel;

      if (!target) {
        if (!row.to || !row.to.active) {
          await mark('skipped', 'recipient is not active');
          result.skipped += 1;
          continue;
        }
        target = row.to.slack_user_id;
        if (!target) {
          // Nobody has to type Slack ids: look the person up by their work email once.
          target = await lookupUserByEmail(row.to.email);
          if (!target) {
            await mark('skipped', `no Slack account for ${row.to.email}`);
            result.skipped += 1;
            continue;
          }
          await admin.from('profiles').update({ slack_user_id: target }).eq('id', row.to.id);
        }
      }

      await postMessage(target, row.body);
      await mark('sent');
      result.sent += 1;
    } catch (err) {
      await mark('failed', err instanceof Error ? err.message : String(err));
      result.failed += 1;
    }
  }

  return result;
}
