import { createClient } from '@/lib/supabase/server';
import { CalendarGrid } from '@/components/calendar/calendar-grid';
import type { ItemCard } from '@/lib/types';

export const metadata = { title: 'Calendar · Kurama' };

/** Month bounds in UTC, padded so the grid's leading and trailing days are covered. */
function monthRange(month: string | undefined) {
  const base = month && /^\d{4}-\d{2}$/.test(month) ? new Date(`${month}-01T00:00:00Z`) : new Date();

  const start = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
  const end = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 1));

  const paddedStart = new Date(start);
  paddedStart.setUTCDate(paddedStart.getUTCDate() - 7);
  const paddedEnd = new Date(end);
  paddedEnd.setUTCDate(paddedEnd.getUTCDate() + 7);

  return { start, end, paddedStart, paddedEnd };
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const { month } = await searchParams;
  const { start, paddedStart, paddedEnd } = monthRange(month);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const [{ data: scheduled }, { data: unscheduled }, { data: me }] = await Promise.all([
    supabase
      .from('item_cards')
      .select('*')
      .neq('status', 'cancelled')
      .not('publish_at', 'is', null)
      .gte('publish_at', paddedStart.toISOString())
      .lt('publish_at', paddedEnd.toISOString())
      .order('publish_at'),
    // Planned work with no publish date yet.
    supabase
      .from('item_cards')
      .select('*')
      .is('publish_at', null)
      .not('status', 'in', '(cancelled,live)')
      .order('created_at')
      .limit(50),
    supabase.from('profiles').select('role').eq('id', user!.id).single(),
  ]);

  return (
    <CalendarGrid
      monthStart={start.toISOString()}
      scheduled={(scheduled ?? []) as ItemCard[]}
      unscheduled={(unscheduled ?? []) as ItemCard[]}
      canReschedule={me?.role === 'director'}
    />
  );
}
