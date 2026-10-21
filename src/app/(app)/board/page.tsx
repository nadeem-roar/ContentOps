import { createClient } from '@/lib/supabase/server';
import { Board } from '@/components/board/board';
import type { ItemCard, Pillar, Profile } from '@/lib/types';

export const metadata = { title: 'Board · Kurama' };

export default async function BoardPage({
  searchParams,
}: {
  searchParams: Promise<{ mine?: string; person?: string }>;
}) {
  const filters = await searchParams;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let itemQuery = supabase.from('item_cards').select('*').neq('status', 'cancelled').order('position');
  if (filters.mine === '1' && user) itemQuery = itemQuery.eq('assignee_id', user.id);
  if (filters.person) itemQuery = itemQuery.eq('assignee_id', filters.person);

  const [{ data: items }, { data: profiles }, { data: pillars }, { data: me }] = await Promise.all([
    itemQuery,
    supabase.from('profiles').select('*').eq('active', true).order('full_name'),
    supabase.from('pillars').select('*').eq('active', true).order('name'),
    supabase.from('profiles').select('role').eq('id', user!.id).single(),
  ]);

  return (
    <Board
      items={(items ?? []) as ItemCard[]}
      people={(profiles ?? []) as Profile[]}
      pillars={(pillars ?? []) as Pillar[]}
      isDirector={me?.role === 'director'}
      activeFilters={filters}
    />
  );
}
