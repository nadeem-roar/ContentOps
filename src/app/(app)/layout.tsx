import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Nav } from '@/components/nav';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const [{ data: found, error: profileError }, { data: unread }, { data: waitingAsks }] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', user.id).maybeSingle(),
    supabase.rpc('my_unread_count'),
    supabase.rpc('my_waiting_asks'),
  ]);

  // A failed query is the database (e.g. migrations not applied), not the person.
  if (profileError) redirect('/auth/signout?reason=setup');

  let profile = found;

  // A session that predates the profile (left over from ContentOps, or from before the
  // migrations ran) never passes through the sign-in callback, so check the allow-list
  // and create the profile here too.
  if (!profile) {
    const { data: ensured, error: ensureError } = await supabase.rpc('ensure_profile');
    if (ensureError) redirect('/auth/signout?reason=setup');
    profile = ensured?.id ? ensured : null;
  }

  // Off the allow-list, or deactivated since. Signing out first means "Back to sign in"
  // really starts a fresh Google sign-in instead of looping back here.
  if (!profile?.active) redirect('/auth/signout?reason=not_allowed');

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
