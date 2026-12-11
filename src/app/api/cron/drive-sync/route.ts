import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { scanDrafts, syncItemFolders } from '@/lib/drive/sync';
import { isAuthorizedCron } from '@/lib/cron-auth';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

/**
 * Every 15 minutes: keep item folders where the plan says (create on assignment, move on
 * reassignment), then pick up files dropped into any item's Drafts/ folder.
 */
export async function POST(request: NextRequest) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = createAdminClient();
  try {
    const folders = await syncItemFolders(admin);
    const drafts = await scanDrafts(admin);
    return NextResponse.json({
      folders: {
        synced: folders.filter((f) => f.status === 'synced').length,
        failed: folders.filter((f) => f.status === 'failed'),
      },
      drafts,
    });
  } catch (err) {
    // PostgrestError is a plain object, not an Error: keep its message too.
    const message =
      err instanceof Error ? err.message : typeof err === 'object' && err && 'message' in err ? String((err as { message: unknown }).message) : String(err);
    console.error(`[cron ${request.nextUrl.pathname}]`, message, err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// Roar scheduled jobs issue GET.
export const GET = POST;
