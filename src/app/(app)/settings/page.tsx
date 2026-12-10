import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import {
  AllowListSection,
  DriveSection,
  PeopleSection,
  RecurringSection,
  RemindersSection,
} from '@/components/settings/sections';

export const metadata = { title: 'Settings · Kurama' };

export default async function SettingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: me } = await supabase.from('profiles').select('role').eq('id', user!.id).single();
  if (me?.role !== 'director') redirect('/board');

  const [people, allowed, rules, settings, recurring, pillars] = await Promise.all([
    supabase.from('profiles').select('id, full_name, email, role, active, slack_user_id, drive_folder_id').order('full_name'),
    supabase.from('allowed_signins').select('id, kind, value, default_role').order('kind').order('value'),
    supabase.from('reminder_rules').select('key, name, enabled').order('name'),
    supabase.from('settings').select('key, value').in('key', ['drive', 'slack']),
    supabase
      .from('recurring_items')
      .select('id, title, pillar_id, format, channels, rrule, publish_time, lead_days, assignee_id, active')
      .order('title'),
    supabase.from('pillars').select('id, name, sub_type').eq('active', true).order('name'),
  ]);

  const byKey = Object.fromEntries((settings.data ?? []).map((s) => [s.key, s.value]));
  const drive = (byKey.drive ?? {}) as { root_folder_id?: string; claude_folder_id?: string | null };
  const slack = (byKey.slack ?? {}) as { channel?: string };

  return (
    <div className="mx-auto max-w-4xl space-y-8 px-4 py-6">
      <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
      <PeopleSection people={people.data ?? []} meId={user!.id} />
      <AllowListSection entries={allowed.data ?? []} />
      <RemindersSection rules={rules.data ?? []} channel={slack.channel ?? ''} />
      <RecurringSection
        items={recurring.data ?? []}
        pillars={pillars.data ?? []}
        people={(people.data ?? []).filter((p) => p.active).map((p) => ({ id: p.id, name: p.full_name ?? p.email }))}
      />
      <DriveSection rootFolderId={drive.root_folder_id ?? ''} claudeFolderId={drive.claude_folder_id ?? ''} />
    </div>
  );
}
