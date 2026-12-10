import Link from 'next/link';
import { redirect } from 'next/navigation';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { MessageSquare } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { AskStatusBadge, OperatorLastRun, type AskStatus } from '@/components/ask/ask-status';
import { cn } from '@/lib/utils';

export const metadata = { title: 'Ask · Kurama' };

const OPEN: AskStatus[] = ['needs_nads', 'claimed', 'queued'];
const CLOSED: AskStatus[] = ['done', 'failed'];

interface AskRow {
  id: string;
  request: string;
  status: AskStatus;
  created_at: string;
  finished_at: string | null;
  question: string | null;
  result_summary: string | null;
  item: { id: string; title: string } | null;
  task_messages: { count: number }[];
}

export default async function AskPage({ searchParams }: { searchParams: Promise<{ show?: 'open' | 'done' }> }) {
  const { show = 'open' } = await searchParams;
  const supabase = await createClient();

  const { data: auth } = await supabase.auth.getUser();
  const { data: me } = await supabase.from('profiles').select('role').eq('id', auth.user!.id).single();
  if (me?.role !== 'director') redirect('/board');

  const [{ data }, { data: lastRun }] = await Promise.all([
    supabase
      .from('operator_tasks')
      .select(
        'id, request, status, created_at, finished_at, question, result_summary, item:content_items ( id, title ), task_messages ( count )',
      )
      .eq('kind', 'ask')
      .in('status', show === 'open' ? OPEN : CLOSED)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase.from('operator_runs').select('started_at').order('started_at', { ascending: false }).limit(1).maybeSingle(),
  ]);

  const rows = ((data ?? []) as unknown as AskRow[]).sort(
    // Anything waiting on Nads goes to the top; otherwise newest first (already ordered).
    (a, b) => Number(b.status === 'needs_nads') - Number(a.status === 'needs_nads'),
  );

  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <div className="flex items-baseline justify-between gap-4">
        <h1 className="text-xl font-semibold tracking-tight">Ask</h1>
        <div className="flex gap-1 text-sm">
          {(['open', 'done'] as const).map((tab) => (
            <Link
              key={tab}
              href={`/ask?show=${tab}`}
              className={cn(
                'rounded-md px-3 py-1 capitalize',
                show === tab ? 'bg-secondary font-medium' : 'text-muted-foreground hover:bg-accent',
              )}
            >
              {tab}
            </Link>
          ))}
        </div>
      </div>
      <div className="mt-1">
        <OperatorLastRun startedAt={lastRun?.started_at ?? null} />
      </div>

      {rows.length === 0 ? (
        <p className="mt-10 text-center text-sm text-muted-foreground">
          {show === 'open' ? 'Nothing open. Press ⌘K on any screen to ask Claude something.' : 'No finished requests yet.'}
        </p>
      ) : (
        <ul className="mt-4 divide-y rounded-lg border bg-card">
          {rows.map((row) => {
            const replies = row.task_messages[0]?.count ?? 0;
            const preview = row.status === 'needs_nads' ? row.question : row.result_summary;
            return (
              <li key={row.id}>
                <Link href={`/ask/${row.id}`} className="block px-4 py-3 hover:bg-accent/50">
                  <div className="flex items-start justify-between gap-3">
                    <p className="line-clamp-2 text-sm font-medium">{row.request}</p>
                    <AskStatusBadge status={row.status} />
                  </div>
                  {preview ? (
                    <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{preview}</p>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>{formatDistanceToNow(parseISO(row.created_at))} ago</span>
                    {row.item ? <span>About: {row.item.title}</span> : null}
                    {replies > 0 ? (
                      <span className="flex items-center gap-1">
                        <MessageSquare className="h-3 w-3" aria-hidden />
                        {replies}
                      </span>
                    ) : null}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
