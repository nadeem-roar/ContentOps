import Link from 'next/link';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { FolderOpen, MessageSquare } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { Badge } from '@/components/ui/badge';
import { PersonPicker } from '@/components/my-work/person-picker';
import { addDays, SYDNEY, todayIn } from '@/lib/dates';
import { statusLabel } from '@/lib/pipeline';
import type { ItemStatus, ReviewKind } from '@/lib/types';

export const metadata = { title: 'My Work · Kurama' };

interface WorkItem {
  id: string;
  title: string;
  format: string;
  channels: string[];
  status: ItemStatus;
  review_kind: ReviewKind | null;
  delivery_due: string | null;
  publish_at: string | null;
  brief: string | null;
  approved_copy: string | null;
  drafts_folder_id: string | null;
  drive_folder_id: string | null;
}

const driveFolder = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;

function dueLabel(due: string | null, today: string) {
  if (!due) return 'No delivery date';
  if (due < today) return `Overdue (was due ${due.slice(8, 10)}/${due.slice(5, 7)})`;
  if (due === today) return 'Due today';
  if (due === addDays(today, 1)) return 'Due tomorrow';
  const d = new Date(`${due}T00:00:00`);
  return `Due ${d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}`;
}

export default async function MyWorkPage({ searchParams }: { searchParams: Promise<{ person?: string }> }) {
  const { person } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const [{ data: me }, { data: team }] = await Promise.all([
    supabase.from('profiles').select('id, role').eq('id', user!.id).single(),
    supabase.from('profiles').select('id, full_name, email, drive_folder_id, role').eq('active', true).order('full_name'),
  ]);

  const isDirector = me?.role === 'director';
  const creatives = (team ?? []).filter((p) => p.role === 'creative');
  // Nads can look at anyone's; he defaults to the first creative, since he has no deliveries.
  const targetId = isDirector ? (person ?? creatives[0]?.id ?? user!.id) : user!.id;
  const target = (team ?? []).find((p) => p.id === targetId);

  const today = todayIn(SYDNEY);
  const weekEnd = addDays(today, 6);
  const horizon = addDays(today, 28);

  const [{ data: items }, { data: feedback }] = await Promise.all([
    supabase
      .from('content_items')
      .select('id, title, format, channels, status, review_kind, delivery_due, publish_at, brief, approved_copy, drafts_folder_id, drive_folder_id')
      .eq('assignee_id', targetId)
      .not('status', 'in', '(live,cancelled)')
      .lte('delivery_due', horizon)
      .order('delivery_due'),
    supabase
      .from('comments')
      .select('id, body, created_at, author_operator, author:profiles!comments_author_id_fkey ( full_name ), item:content_items!inner ( id, title, assignee_id )')
      .eq('item.assignee_id', targetId)
      .eq('resolved', false)
      // Claude's comments have no author_id; neq alone would drop them.
      .or(`author_id.is.null,author_id.neq.${targetId}`)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  const rows = (items ?? []) as WorkItem[];
  const thisWeek = rows.filter((i) => i.delivery_due && i.delivery_due <= weekEnd);
  const comingUp = rows.filter((i) => i.delivery_due && i.delivery_due > weekEnd);
  const notes = (feedback ?? []) as unknown as {
    id: string;
    body: string;
    created_at: string;
    author_operator: boolean;
    author: { full_name: string | null } | null;
    item: { id: string; title: string };
  }[];

  const firstName = (target?.full_name ?? target?.email ?? '').split(/[\s@]/)[0];

  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">
          {isDirector ? `${firstName}'s work` : 'My work'}
        </h1>
        <div className="flex items-center gap-3">
          {isDirector ? (
            <PersonPicker
              people={creatives.map((p) => ({ id: p.id, name: p.full_name ?? p.email }))}
              value={targetId}
            />
          ) : null}
          {target?.drive_folder_id ? (
            <a
              href={driveFolder(target.drive_folder_id)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-accent"
            >
              <FolderOpen className="h-4 w-4" aria-hidden /> Drive folder
            </a>
          ) : null}
        </div>
      </div>

      <Section title="Due this week" empty="Nothing due this week.">
        {thisWeek.map((item) => (
          <li key={item.id} className="p-4">
            <ItemHeader item={item} today={today} />
            {item.approved_copy || item.brief ? (
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer text-muted-foreground">
                  {item.approved_copy ? 'Approved copy and brief' : 'Brief'}
                </summary>
                {item.approved_copy ? (
                  <div className="mt-2">
                    <p className="text-xs font-medium text-muted-foreground">Approved copy</p>
                    <p className="whitespace-pre-wrap">{item.approved_copy}</p>
                  </div>
                ) : null}
                {item.brief ? (
                  <div className="mt-2">
                    <p className="text-xs font-medium text-muted-foreground">Brief</p>
                    <p className="whitespace-pre-wrap">{item.brief}</p>
                  </div>
                ) : null}
              </details>
            ) : null}
          </li>
        ))}
      </Section>

      <Section title="Coming up (next 4 weeks)" empty="Nothing planned yet.">
        {comingUp.map((item) => (
          <li key={item.id} className="p-4">
            <ItemHeader item={item} today={today} />
          </li>
        ))}
      </Section>

      <Section title="Feedback waiting" empty="No open feedback.">
        {notes.map((n) => (
          <li key={n.id} className="p-4">
            <Link href={`/items/${n.item.id}`} className="block hover:underline">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <MessageSquare className="h-3 w-3" aria-hidden />
                <span className="font-medium text-foreground">
                  {n.author_operator ? 'Claude' : (n.author?.full_name ?? 'Someone')}
                </span>
                on {n.item.title} · {formatDistanceToNow(parseISO(n.created_at))} ago
              </div>
              <p className="mt-1 line-clamp-3 text-sm">{n.body}</p>
            </Link>
          </li>
        ))}
      </Section>
    </div>
  );
}

function Section({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <section className="mt-6">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y rounded-lg border bg-card">{children}</ul>
      )}
    </section>
  );
}

function ItemHeader({ item, today }: { item: WorkItem; today: string }) {
  const overdue = item.delivery_due !== null && item.delivery_due < today;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link href={`/items/${item.id}`} className="font-medium hover:underline">
        {item.title}
      </Link>
      <Badge variant="secondary">{item.format}</Badge>
      <Badge variant={item.status === 'your_review' ? 'warning' : 'outline'}>
        {statusLabel(item.status, item.review_kind)}
      </Badge>
      <span className={`text-sm ${overdue ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
        {dueLabel(item.delivery_due, today)}
      </span>
      {item.drafts_folder_id ? (
        <a
          href={driveFolder(item.drafts_folder_id)}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline"
        >
          <FolderOpen className="h-3 w-3" aria-hidden /> Drafts folder
        </a>
      ) : null}
    </div>
  );
}
