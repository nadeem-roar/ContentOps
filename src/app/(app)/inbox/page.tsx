import { createClient } from '@/lib/supabase/server';
import { InboxList, type InboxRow } from '@/components/inbox-list';

export const metadata = { title: 'Inbox · Kurama' };

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: 'unread' | 'all' }>;
}) {
  const { filter = 'unread' } = await searchParams;
  const supabase = await createClient();

  let query = supabase
    .from('comment_recipients')
    .select(
      `
        read_at,
        reason,
        comment:comments!inner (
          id, body, created_at, resolved, author_operator, item_id,
          author:profiles!comments_author_id_fkey ( id, full_name, avatar_url ),
          item:content_items!inner ( id, title, channels, assignee_id )
        )
      `,
    )
    .order('created_at', { referencedTable: 'comments', ascending: false })
    .limit(100);

  if (filter === 'unread') query = query.is('read_at', null);

  const [{ data }, { data: auth }] = await Promise.all([query, supabase.auth.getUser()]);
  const { data: me } = await supabase.from('profiles').select('id, role').eq('id', auth.user!.id).single();

  return (
    <InboxList
      rows={(data ?? []) as unknown as InboxRow[]}
      filter={filter}
      me={{ id: me?.id ?? '', isDirector: me?.role === 'director' }}
    />
  );
}
