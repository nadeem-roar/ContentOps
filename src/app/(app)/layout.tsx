import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Nav } from '@/components/nav';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const [{ data: profile, error: profileError }, { data: unread }, { data: waitingAsks }] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', user.id).single(),
    supabase.rpc('my_unread_count'),
    supabase.rpc('my_waiting_asks'),
  ]);

  // A failed query is the database (e.g. migrations not applied), not the person.
  if (profileError && profileError.code !== 'PGRST116') redirect('/auth/error?reason=setup');

  // The callback checks the allow-list at sign-in; this catches someone deactivated since.
  if (!profile?.active) redirect('/auth/error?reason=not_allowed');

  return (
    <div className="flex min-h-screen flex-col">
      <Nav
        profile={profile}
        unreadCount={typeof unread === 'number' ? unread : 0}
        waitingAsks={typeof waitingAsks === 'number' ? waitingAsks : 0}
      />
      <main className="flex-1">{children}</main>
    </div>
  );
}
