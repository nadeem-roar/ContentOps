import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { publicOrigin } from '@/lib/public-url';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');

  // Not request.url's origin: behind a proxy that is the container's internal address.
  const origin = publicOrigin(request);
  const next = searchParams.get('next') ?? '/';

  // The sign-up trigger refuses anyone off the allow-list, and Supabase reports that back
  // as an error on this redirect rather than a code.
  if (searchParams.get('error')) {
    return NextResponse.redirect(`${origin}/auth/signout?reason=not_allowed`);
  }

  if (!code) {
    return NextResponse.redirect(`${origin}/auth/error?reason=missing_code`);
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);

  if (error || !data.user?.email) {
    return NextResponse.redirect(`${origin}/auth/error?reason=exchange_failed`);
  }

  // Re-checks the allow-list (it may have changed since this account was created) and
  // creates the profile for accounts that predate it. Null means "not allowed in".
  const { data: profile, error: profileError } = await supabase.rpc('ensure_profile');

  // An error here is the database, not the person: most often Kurama's migrations haven't
  // been applied. Saying "not on the allow-list" would send them chasing the wrong fix.
  if (profileError) {
    console.error('ensure_profile failed', profileError.code, profileError.message);
    await supabase.auth.signOut();
    return NextResponse.redirect(`${origin}/auth/error?reason=setup`);
  }

  if (!profile?.id) {
    await supabase.auth.signOut();
    return NextResponse.redirect(`${origin}/auth/error?reason=not_allowed`);
  }

  return NextResponse.redirect(`${origin}${next.startsWith('/') && !next.startsWith('//') ? next : '/'}`);
}
