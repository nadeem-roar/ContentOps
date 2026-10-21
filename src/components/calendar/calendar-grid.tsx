'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isToday,
  parseISO,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { setPublishAt } from '@/app/actions/board';
import { SYDNEY, todayIn, zonedTimeToIso } from '@/lib/dates';
import type { ItemCard } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Default publish slot (Sydney) when Nads drops an item on a day without picking a time. */
const DEFAULT_TIME = '09:00';

/** One colour per channel, so the month reads at a glance. */
const CHANNEL_COLOURS: Record<string, string> = {
  instagram: '#d6249f',
  facebook: '#1877f2',
  linkedin: '#0a66c2',
  tiktok: '#111111',
  youtube: '#ff0000',
  email: '#0f9d58',
};

function channelColour(item: ItemCard): string {
  return CHANNEL_COLOURS[item.channels[0] ?? ''] ?? 'hsl(var(--border))';
}

/** The Sydney calendar day an instant falls on. Publish times are Sydney times. */
function sydneyDay(iso: string): string {
  return todayIn(SYDNEY, parseISO(iso));
}

function sydneyTime(iso: string): string {
  return new Intl.DateTimeFormat('en-AU', { timeZone: SYDNEY, hour: 'numeric', minute: '2-digit' }).format(
    parseISO(iso),
  );
}

export function CalendarGrid({
  monthStart,
  scheduled,
  unscheduled,
  canReschedule,
}: {
  monthStart: string;
  scheduled: ItemCard[];
  unscheduled: ItemCard[];
  canReschedule: boolean;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The server sends UTC midnight on the 1st. parseISO would convert that into local
  // time, which lands in the previous month for anyone west of UTC and renders the whole
  // grid a month out, so read the year and month off the string and build a local date.
  const month = useMemo(() => {
    const [year, monthOfYear] = monthStart.slice(0, 7).split('-').map(Number);
    return new Date(year, monthOfYear - 1, 1);
  }, [monthStart]);

  const days = useMemo(
    () =>
      eachDayOfInterval({
        start: startOfWeek(startOfMonth(month), { weekStartsOn: 1 }),
        end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }),
      }),
    [month],
  );

  const byDay = useMemo(() => {
    const map = new Map<string, ItemCard[]>();
    for (const card of scheduled) {
      if (!card.publish_at) continue;
      const key = sydneyDay(card.publish_at);
      map.set(key, [...(map.get(key) ?? []), card]);
    }
    return map;
  }, [scheduled]);

  function goToMonth(delta: number) {
    router.push(`/calendar?month=${format(addMonths(month, delta), 'yyyy-MM')}`);
  }

  /** Place the selected card on a day. Clicking a day with nothing selected does nothing. */
  function placeOnDay(day: Date) {
    if (!selected || !canReschedule) return;

    startTransition(async () => {
      const result = await setPublishAt({
        itemId: selected,
        publishAt: zonedTimeToIso(`${format(day, 'yyyy-MM-dd')}T${DEFAULT_TIME}`, SYDNEY),
      });

      if (!result.ok) setError(result.error ?? 'Could not set that date.');
      else setError(null);

      setSelected(null);
      router.refresh();
    });
  }

  return (
    <div className="flex h-[calc(100vh-3.5rem)]">
      <div className="flex flex-1 flex-col">
        <header className="flex items-center gap-3 border-b px-4 py-2.5">
          <h1 className="text-sm font-semibold">{format(month, 'MMMM yyyy')}</h1>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" onClick={() => goToMonth(-1)} aria-label="Previous month">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => goToMonth(1)} aria-label="Next month">
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          {selected ? (
            <p className="ml-2 text-sm text-muted-foreground">
              Pick a day to publish it (9am Sydney).{' '}
              <button className="underline" onClick={() => setSelected(null)}>
                Cancel
              </button>
            </p>
          ) : null}
          {error ? <p className="ml-2 text-sm text-destructive">{error}</p> : null}
        </header>

        <div className="grid grid-cols-7 border-b text-xs font-medium text-muted-foreground">
          {DAY_LABELS.map((label) => (
            <div key={label} className="px-2 py-1.5">
              {label}
            </div>
          ))}
        </div>

        <div className="grid flex-1 grid-cols-7 auto-rows-fr overflow-y-auto">
          {days.map((day) => {
            const key = format(day, 'yyyy-MM-dd');
            const cards = byDay.get(key) ?? [];
            const outsideMonth = !isSameMonth(day, month);

            return (
              <div
                key={key}
                onClick={() => placeOnDay(day)}
                className={cn(
                  'min-h-24 border-b border-r p-1.5 transition-colors',
                  outsideMonth && 'bg-muted/30 text-muted-foreground',
                  selected && 'cursor-copy hover:bg-accent',
                )}
              >
                <span
                  className={cn(
                    'inline-flex h-5 w-5 items-center justify-center rounded-full text-xs',
                    isToday(day) && 'bg-primary font-semibold text-primary-foreground',
                  )}
                >
                  {format(day, 'd')}
                </span>

                <div className="mt-1 space-y-1">
                  {cards.map((card) => (
                    <Link
                      key={card.id}
                      href={`/items/${card.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className="block truncate rounded border-l-4 bg-card px-1.5 py-1 text-[11px] leading-tight shadow-sm hover:bg-accent"
                      style={{ borderLeftColor: channelColour(card) }}
                      title={`${card.channels.join(', ')} · ${card.title}`}
                    >
                      <span className="text-muted-foreground">
                        {card.publish_at ? sydneyTime(card.publish_at) : ''}
                      </span>{' '}
                      {card.title}
                    </Link>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <aside className="hidden w-72 shrink-0 flex-col border-l md:flex">
        <header className="border-b px-3 py-2.5">
          <h2 className="text-sm font-semibold">No publish date</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {canReschedule ? 'Select one, then click a day.' : 'Waiting for Nads to date these.'}
          </p>
        </header>

        <div className="flex-1 space-y-2 overflow-y-auto p-2">
          {unscheduled.map((card) => (
            <button
              key={card.id}
              onClick={() => canReschedule && setSelected(selected === card.id ? null : card.id)}
              className={cn(
                'w-full rounded-lg border bg-card p-2 text-left text-xs shadow-sm transition-colors hover:bg-accent',
                selected === card.id && 'ring-2 ring-primary',
              )}
            >
              <p className="font-medium leading-snug">{card.title}</p>
              <p className="mt-1 text-muted-foreground">
                {card.channels.join(', ') || card.format}
              </p>
            </button>
          ))}

          {unscheduled.length === 0 ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              Everything has a date.
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
