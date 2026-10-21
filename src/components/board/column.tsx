'use client';

import { useDroppable } from '@dnd-kit/core';
import { cn } from '@/lib/utils';
import type { ItemCard, ItemStatus } from '@/lib/types';
import { CardTile } from './card-tile';

export function Column({
  status,
  label,
  items,
  draggable,
}: {
  status: ItemStatus;
  label: string;
  items: ItemCard[];
  draggable: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status, disabled: !draggable });

  return (
    <section
      ref={setNodeRef}
      aria-label={label}
      className={cn(
        'flex w-72 shrink-0 flex-col rounded-xl border bg-muted/40 transition-colors',
        isOver && 'border-primary/50 bg-accent',
      )}
    >
      <header className="flex items-center justify-between gap-2 px-3 py-2.5">
        <h2 className="text-sm font-semibold">{label}</h2>
        <span className="rounded-md px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
          {items.length}
        </span>
      </header>

      <div className="flex flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3">
        {items.map((item) => (
          <CardTile key={item.id} item={item} draggable={draggable} />
        ))}

        {items.length === 0 ? (
          <p className="px-1 py-6 text-center text-xs text-muted-foreground">Nothing here.</p>
        ) : null}
      </div>
    </section>
  );
}
