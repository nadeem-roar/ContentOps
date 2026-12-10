import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { AskStatusBadge, OperatorLastRun, type AskStatus } from '@/components/ask/ask-status';
import { AskThread, type ThreadMessage } from '@/components/ask/ask-thread';

export const metadata = { title: 'Ask · Kurama' };

export default async function AskThreadPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  const supabase = await createClient();

  const { data: auth } = await supabase.auth.getUser();
  const { data: me } = await supabase.from('profiles').select('role').eq('id', auth.user!.id).single();
  if (me?.role !== 'director') redirect('/board');

  const [{ data: task }, { data: messages }, { data: lastRun }] = await Promise.all([
    supabase
      .from('operator_tasks')
      .select('id, request, status, created_at, question, result_summary, item:content_items ( id, title )')
      .eq('id', taskId)
      .eq('kind', 'ask')
      .maybeSingle(),
    supabase
      .from('task_messages')
      .select('id, body, attachments, author_operator, created_at, author:profiles ( full_name, avatar_url )')
      .eq('task_id', taskId)
      .order('created_at'),
    supabase.from('operator_runs').select('started_at').order('started_at', { ascending: false }).limit(1).maybeSingle(),
  ]);

  if (!task) notFound();

  const item = task.item as unknown as { id: string; title: string } | null;
  const status = task.status as AskStatus;

  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <Link href="/ask" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Ask
      </Link>

      <div className="mt-3 flex items-center gap-3">
        <AskStatusBadge status={status} />
        {item ? (
          <Link href={`/items/${item.id}`} className="text-sm text-muted-foreground hover:underline">
            About: {item.title}
          </Link>
        ) : null}
      </div>
      {status === 'queued' ? (
        <div className="mt-1">
          <OperatorLastRun startedAt={lastRun?.started_at ?? null} />
        </div>
      ) : null}

      <AskThread
        taskId={task.id}
        request={task.request ?? ''}
        createdAt={task.created_at}
        status={status}
        question={task.question}
        summary={task.result_summary}
        messages={(messages ?? []) as unknown as ThreadMessage[]}
      />
    </div>
  );
}
