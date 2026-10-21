'use client';

import Link from 'next/link';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { CalendarClock, CloudUpload, Flag, ImageIcon, MessageSquare } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { SYDNEY, todayIn } from '@/lib/dates';
import { cn } from '@/lib/utils';
import type { ItemCard } from '@/lib/types';

const DONE = new Set(['ready', 'live', 'cancelled']);

export function CardTile({
  item,
  isOverlay,
  draggable = false,
}: {
  item: ItemCard;
  isOverlay?: boolean;
  draggable?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: isOverlay || !draggable,
  });

  const overdue =
    item.delivery_due !== null && item.delivery_due < todayIn(SYDNEY) && !DONE.has(item.status);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      className={cn(
        'group relative rounded-lg border bg-card p-3 shadow-sm transition-shadow hover:shadow-md',
        draggable && 'cursor-grab active:cursor-grabbing',
        isDragging && !isOverlay && 'opacity-40',
        isOverlay && 'rotate-2 shadow-lg',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <Link
          href={`/items/${item.id}`}
          className="text-sm font-medium leading-snug hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {item.title}
        </Link>
        {item.assignee_id ? (
          <Avatar name={item.assignee_name} src={item.assignee_avatar_url} />
        ) : (
          <span className="rounded-full border border-dashed px-1.5 py-0.5 text-[10px] text-muted-foreground">
            Claude
          </span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {item.review_kind ? (
          <Badge variant="warning">{item.review_kind === 'copy' ? 'copy review' : 'creative review'}</Badge>
        ) : null}
        {item.channels.map((channel) => (
          <Badge key={channel} variant="secondary">
            {channel}
          </Badge>
        ))}
        <Badge variant="secondary">{item.format}</Badge>
      </div>

      {item.pillar_name || item.campaign_tag ? (
        <p className="mt-2 truncate text-xs text-muted-foreground">
          {[item.pillar_name, item.campaign_tag].filter(Boolean).join(' · ')}
        </p>
      ) : null}

      {item.status === 'blocked' && item.blocked_reason ? (
        <p className="mt-2 text-xs text-destructive">{item.blocked_reason}</p>
      ) : null}

      <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
        {item.latest_flags.length > 0 ? (
          <span
            className="flex items-center gap-1 text-amber-600"
            title={item.latest_flags.map((f) => f.message).join('\n')}
          >
            <Flag className="h-3.5 w-3.5" />
            {item.latest_flags.length}
          </span>
        ) : null}

        {item.asset_count > 0 ? (
          <span className="flex items-center gap-1" title={`${item.asset_count} creatives`}>
            <ImageIcon className="h-3.5 w-3.5" />v{item.latest_asset_version}
          </span>
        ) : null}

        {item.open_comment_count > 0 ? (
          <span className="flex items-center gap-1" title={`${item.open_comment_count} open comments`}>
            <MessageSquare className="h-3.5 w-3.5" />
            {item.open_comment_count}
          </span>
        ) : null}

        {item.has_unfiled_final ? (
          <span className="flex items-center gap-1 text-amber-600" title="Moving to Final/ in Drive">
            <CloudUpload className="h-3.5 w-3.5" />
            filing
          </span>
        ) : null}

        {item.delivery_due && !DONE.has(item.status) ? (
          <span className={cn('ml-auto', overdue && 'font-medium text-destructive')}>
            due {format(parseISO(item.delivery_due), 'd MMM')}
          </span>
        ) : item.publish_at ? (
          <span className="ml-auto flex items-center gap-1">
            <CalendarClock className="h-3.5 w-3.5" />
            {format(parseISO(item.publish_at), 'd MMM')}
          </span>
        ) : null}
      </div>
    </div>
  );
}
