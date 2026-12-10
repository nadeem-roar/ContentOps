import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { publicOrigin } from '@/lib/public-url';

const REASONS = new Set(['not_allowed', 'setup']);

/**
 * Ends the session, then shows why. Server components can't clear cookies, so the app
 * layout sends people here when they can't be let in. Without this a stale session would
 * bounce /login → /board → error forever.
 */
export async function GET(request: NextRequest) {
  const reason = request.nextUrl.searchParams.get('reason') ?? '';
  const supabase = await createClient();
  await supabase.auth.signOut();

  const origin = publicOrigin(request);
  const target = REASONS.has(reason) ? `/auth/error?reason=${reason}` : '/login';
  return NextResponse.redirect(`${origin}${target}`);
}
