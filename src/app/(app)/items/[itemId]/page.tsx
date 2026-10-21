import { notFound } from 'next/navigation';
import Link from 'next/link';
import { format, parseISO } from 'date-fns';
import { ArrowLeft, ExternalLink, Flag } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { CardComments } from '@/components/card-comments';
import { AssetPanel } from '@/components/asset-panel';
import { ReviewActions } from '@/components/review-actions';
import { statusLabel } from '@/lib/pipeline';
import type { Asset, ContentItem, ContentVersion, ItemLinks } from '@/lib/types';

export const metadata = { title: 'Item · Kurama' };

const LINK_LABELS: Record<keyof ItemLinks, string> = {
  klaviyo_template: 'Klaviyo template',
  klaviyo_campaign: 'Klaviyo campaign',
  postiz_post: 'Postiz post',
  canva: 'Canva',
  live_url: 'Live',
  scheduled_at: 'Scheduled',
};

function MetaBlock({ meta }: { meta: Record<string, unknown> | null }) {
  const entries = Object.entries(meta ?? {}).filter(([, v]) => typeof v === 'string' && v);
  if (entries.length === 0) return null;
  return (
    <dl className="mt-3 grid gap-2 text-sm">
      {entries.map(([key, value]) => (
        <div key={key}>
          <dt className="text-xs capitalize text-muted-foreground">{key.replace(/_/g, ' ')}</dt>
          <dd className="whitespace-pre-wrap">{value as string}</dd>
        </div>
      ))}
    </dl>
  );
}

export default async function ItemPage({ params }: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const [{ data: row }, { data: me }] = await Promise.all([
    supabase
      .from('content_items')
      .select(
        `*,
         assignee:profiles!content_items_assignee_id_fkey ( id, full_name, avatar_url, drive_folder_id ),
         pillar:pillars ( name, sub_type )`,
      )
      .eq('id', itemId)
      .single(),
    supabase.from('profiles').select('role').eq('id', user!.id).single(),
  ]);

  if (!row) notFound();

  const item = row as ContentItem & {
    assignee: { id: string; full_name: string | null; avatar_url: string | null } | null;
    pillar: { name: string; sub_type: string | null } | null;
  };
  const isDirector = me?.role === 'director';
  const isMine = item.assignee?.id === user!.id;

  const [{ data: versions }, { data: assets }, { data: comments }] = await Promise.all([
    supabase
      .from('content_versions')
      .select('*')
      .eq('item_id', itemId)
      .order('created_at', { ascending: false })
      .limit(10),
    supabase.from('assets').select('*').eq('item_id', itemId).order('version', { ascending: false }),
    supabase
      .from('comments')
      .select('*, author:profiles!comments_author_id_fkey ( id, full_name, avatar_url )')
      .eq('item_id', itemId)
      .order('created_at'),
  ]);

  const latest = (versions?.[0] ?? null) as ContentVersion | null;
  const inCopyReview = item.status === 'your_review' && item.review_kind === 'copy';
  const links = Object.entries(item.links ?? {}).filter(([, v]) => v) as [keyof ItemLinks, string][];

  return (
    <div className="mx-auto max-w-4xl p-4">
      <Link
        href="/board"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Board
      </Link>

      <div className="rounded-lg border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={item.status === 'your_review' ? 'warning' : 'secondary'}>
            {statusLabel(item.status, item.review_kind)}
          </Badge>
          {item.pillar ? <Badge variant="outline">{item.pillar.name}</Badge> : null}
          {item.campaign_tag ? <Badge variant="outline">{item.campaign_tag}</Badge> : null}
          {item.channels.map((c) => (
            <Badge key={c} variant="secondary">
              {c}
            </Badge>
          ))}
          <Badge variant="secondary">{item.format}</Badge>

          <span className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
            {item.assignee ? (
              <>
                <Avatar name={item.assignee.full_name} src={item.assignee.avatar_url} />
                {item.assignee.full_name}
              </>
            ) : (
              'Claude builds this'
            )}
          </span>
        </div>

        <h1 className="mt-3 text-xl font-semibold tracking-tight">{item.title}</h1>

        {item.status === 'blocked' ? (
          <p className="mt-2 text-sm text-destructive">Blocked: {item.blocked_reason}</p>
        ) : null}

        <dl className="mt-4 grid grid-cols-2 gap-3 border-t pt-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-muted-foreground">Delivery due</dt>
            <dd>{item.delivery_due ? format(parseISO(item.delivery_due), 'EEE d MMM yyyy') : '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Publish</dt>
            <dd>{item.publish_at ? format(parseISO(item.publish_at), 'EEE d MMM, h:mm a') : '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Drive</dt>
            <dd>
              {item.drive_folder_id ? (
                <a
                  href={`https://drive.google.com/drive/folders/${item.drive_folder_id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  Item folder <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                '—'
              )}
            </dd>
          </div>
        </dl>

        {links.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            {links.map(([key, value]) =>
              key === 'scheduled_at' ? (
                <span key={key} className="text-muted-foreground">
                  Scheduled {format(parseISO(value), 'd MMM, h:mm a')}
                </span>
              ) : (
                <a
                  key={key}
                  href={value}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  {LINK_LABELS[key]} <ExternalLink className="h-3 w-3" />
                </a>
              ),
            )}
          </div>
        ) : null}
      </div>

      {item.brief ? (
        <section className="mt-4 rounded-lg border bg-card p-5 shadow-sm">
          <h2 className="text-sm font-semibold">Brief</h2>
          <p className="mt-2 whitespace-pre-wrap text-sm">{item.brief}</p>
        </section>
      ) : null}

      {inCopyReview && latest ? (
        <section className="mt-4 rounded-lg border border-amber-300 bg-card p-5 shadow-sm dark:border-amber-800">
          <h2 className="text-sm font-semibold">Draft for your review</h2>
          {latest.flags.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {latest.flags.map((flag) => (
                <li key={flag.code + flag.message} className="flex items-start gap-1.5 text-sm text-amber-700">
                  <Flag className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {flag.message}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="mt-3 whitespace-pre-wrap text-sm">{latest.copy}</p>
          <MetaBlock meta={latest.meta} />
        </section>
      ) : null}

      {item.approved_copy ? (
        <section className="mt-4 rounded-lg border bg-card p-5 shadow-sm">
          <h2 className="text-sm font-semibold">Approved copy</h2>
          <p className="mt-2 whitespace-pre-wrap text-sm">{item.approved_copy}</p>
          <MetaBlock meta={item.approved_meta} />
        </section>
      ) : null}

      {isDirector && item.status === 'your_review' && item.review_kind ? (
        <ReviewActions itemId={item.id} kind={item.review_kind} />
      ) : null}

      <AssetPanel
        itemId={itemId}
        assets={(assets ?? []) as Asset[]}
        canUpload={isDirector || isMine}
      />
      <CardComments itemId={itemId} comments={(comments ?? []) as any} canComment={isDirector || isMine} />
    </div>
  );
}
