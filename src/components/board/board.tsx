'use client';

import { useMemo, useOptimistic, useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { moveItem } from '@/app/actions/board';
import { BOARD_STAGES, canDrag } from '@/lib/pipeline';
import type { ItemCard, ItemStatus, Pillar, Profile } from '@/lib/types';
import { Column } from './column';
import { CardTile } from './card-tile';
import { BoardFilters } from './filters';
import { NewItemDialog } from './new-item-dialog';
import { Alert } from './alert';

interface BoardProps {
  items: ItemCard[];
  people: Profile[];
  pillars: Pillar[];
  isDirector: boolean;
  activeFilters: { mine?: string; person?: string };
}

const STATUS_IDS = new Set<string>(BOARD_STAGES.map((s) => s.status));

export function Board({ items, people, pillars, isDirector, activeFilters }: BoardProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Optimistic: the card jumps immediately, and snaps back if the move is refused.
  const [optimisticItems, applyOptimistic] = useOptimistic(
    items,
    (state: ItemCard[], move: { itemId: string; status: ItemStatus; position: number }) =>
      state.map((c) => (c.id === move.itemId ? { ...c, status: move.status, position: move.position } : c)),
  );

  const sensors = useSensors(
    // A small threshold so a click to open an item is not read as a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  const byStatus = useMemo(() => {
    const map = new Map<ItemStatus, ItemCard[]>();
    for (const stage of BOARD_STAGES) map.set(stage.status, []);
    for (const item of optimisticItems) map.get(item.status)?.push(item);
    for (const list of map.values()) list.sort((a, b) => a.position - b.position);
    return map;
  }, [optimisticItems]);

  const draggingItem = optimisticItems.find((c) => c.id === draggingId) ?? null;

  function handleDragStart(event: DragStartEvent) {
    setDraggingId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setDraggingId(null);

    const { active, over } = event;
    if (!over) return;

    const itemId = String(active.id);
    const item = optimisticItems.find((c) => c.id === itemId);
    if (!item) return;

    // Dropping on a column drops at the end; dropping on a card inserts above it.
    const overId = String(over.id);
    const overItem = optimisticItems.find((c) => c.id === overId);
    const toStatus = (STATUS_IDS.has(overId) ? overId : overItem?.status) as ItemStatus | undefined;
    if (!toStatus) return;

    if (!canDrag(item.status, toStatus)) {
      setProblem(
        toStatus === 'your_review'
          ? 'Items reach Your review when a draft is saved or a creative is uploaded.'
          : 'Approve it or request changes on the item to move it on.',
      );
      return;
    }

    let blockedReason: string | undefined;
    if (toStatus === 'blocked' && item.status !== 'blocked') {
      blockedReason = window.prompt('What’s it blocked on?')?.trim();
      if (!blockedReason) return;
    }

    const target = (byStatus.get(toStatus) ?? []).filter((c) => c.id !== itemId);
    let before: number | null;
    let after: number | null;

    if (overItem && !STATUS_IDS.has(overId)) {
      const index = target.findIndex((c) => c.id === overItem.id);
      before = index > 0 ? target[index - 1].position : null;
      after = target[index]?.position ?? null;
    } else {
      before = target.length > 0 ? target[target.length - 1].position : null;
      after = null;
    }

    if (toStatus === item.status && before === null && after === null) return;

    const nextPosition =
      before === null && after === null
        ? 1000
        : before === null
          ? after! - 1000
          : after === null
            ? before + 1000
            : (before + after) / 2;

    startTransition(async () => {
      applyOptimistic({ itemId, status: toStatus, position: nextPosition });

      const result = await moveItem({
        itemId,
        toStatus,
        beforePosition: before,
        afterPosition: after,
        blockedReason,
      });

      if (!result.ok) setProblem(result.error ?? 'That move was refused.');

      // Re-read either way: on failure to undo the optimistic jump.
      router.refresh();
    });
  }

  function setFilter(key: string, value: string | null) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    router.push(`/board?${params.toString()}`);
  }

  const columns = BOARD_STAGES.map((stage) => (
    <SortableContext
      key={stage.status}
      items={(byStatus.get(stage.status) ?? []).map((c) => c.id)}
      strategy={verticalListSortingStrategy}
    >
      <Column
        status={stage.status}
        label={stage.label}
        items={byStatus.get(stage.status) ?? []}
        draggable={isDirector}
      />
    </SortableContext>
  ));

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col">
      <BoardFilters
        people={people}
        active={activeFilters}
        onChange={setFilter}
        action={isDirector ? <NewItemDialog people={people} pillars={pillars} /> : null}
      />

      {problem ? (
        <Alert title="Not moved" messages={[problem]} onDismiss={() => setProblem(null)} />
      ) : null}

      {isDirector ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <div className="flex flex-1 gap-4 overflow-x-auto p-4">{columns}</div>
          <DragOverlay>{draggingItem ? <CardTile item={draggingItem} isOverlay /> : null}</DragOverlay>
        </DndContext>
      ) : (
        <div className="flex flex-1 gap-4 overflow-x-auto p-4">{columns}</div>
      )}
    </div>
  );
}
