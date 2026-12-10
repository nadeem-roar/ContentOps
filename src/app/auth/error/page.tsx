const REASONS: Record<string, string> = {
  not_allowed:
    'That Google account isn’t on the Kurama allow-list. Sign in with your Creator Flow account, or ask Nads to add you.',
  setup:
    'Kurama’s database isn’t set up yet, so nobody can sign in. Nads: run supabase/reset/kurama_setup_once.sql in the Supabase SQL Editor.',
  missing_code: 'The sign-in link was incomplete. Try again.',
  exchange_failed: 'We couldn’t complete sign-in. Try again.',
};

export default async function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8 text-center shadow-sm">
        <h1 className="text-lg font-semibold">Sign-in failed</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {REASONS[reason ?? ''] ?? 'Something went wrong signing you in.'}
        </p>
        <a href="/login" className="mt-6 inline-block text-sm font-medium underline">
          Back to sign in
        </a>
      </div>
    </main>
  );
}
