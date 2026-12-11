import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendPendingReminders } from '@/lib/reminders';
import { isAuthorizedCron } from '@/lib/cron-auth';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

/**
 * Every 15 minutes: create the next four weeks of recurring items, queue the reminders
 * that are due (spec Section 7), then send whatever is pending to Slack.
 */
export async function POST(request: NextRequest) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = createAdminClient();
  try {
    const { data: created, error: recurringError } = await admin.rpc('materialize_recurring');
    if (recurringError) throw recurringError;

    const { data: queued, error: queueError } = await admin.rpc('queue_due_reminders');
    if (queueError) throw queueError;

    const sent = await sendPendingReminders(admin);
    return NextResponse.json({ recurringCreated: created ?? 0, queued: queued ?? 0, ...sent });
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
