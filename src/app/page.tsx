import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

/** Creatives start on My Work; Nads starts on the Board (Home arrives in Step 3). */
export default async function Home() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: me } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
  redirect(me?.role === 'creative' ? '/my-work' : '/board');
}
