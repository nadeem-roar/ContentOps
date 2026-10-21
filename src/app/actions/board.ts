'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { canDrag } from '@/lib/pipeline';
import type { ItemStatus } from '@/lib/types';

export interface ActionResult {
  ok: boolean;
  error?: string;
}

const STATUSES = [
  'planned', 'drafting', 'your_review', 'in_production', 'ready', 'live', 'blocked', 'cancelled',
] as const;

/** Postgres raises our own refusals with a "Kurama: " prefix. Show those as written. */
function friendly(message: string): string {
  return message.startsWith('Kurama: ') ? message.slice('Kurama: '.length) : message;
}

const moveSchema = z.object({
  itemId: z.string().uuid(),
  toStatus: z.enum(STATUSES),
  beforePosition: z.number().nullable(),
  afterPosition: z.number().nullable(),
  blockedReason: z.string().trim().max(500).optional(),
});

function positionBetween(before: number | null, after: number | null): number {
  if (before === null && after === null) return 1000;
  if (before === null) return after! - 1000;
  if (after === null) return before + 1000;
  return (before + after) / 2;
}

/**
 * Moves an item on the Board. Only Nads can, and only where no approval is needed; the
 * database refuses anything else (see 0003_workflow.sql), and RLS refuses creatives.
 */
export async function moveItem(input: z.infer<typeof moveSchema>): Promise<ActionResult> {
  const parsed = moveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Invalid move request.' };

  const { itemId, toStatus, beforePosition, afterPosition, blockedReason } = parsed.data;
  const supabase = await createClient();

  const { data: item } = await supabase.from('content_items').select('status').eq('id', itemId).single();
  if (!item) return { ok: false, error: 'Item not found.' };

  if (!canDrag(item.status as ItemStatus, toStatus)) {
    return {
      ok: false,
      error:
        toStatus === 'your_review'
          ? 'Items reach Your review when a draft is saved or a creative is uploaded.'
          : 'Approve it or request changes in Review to move it on.',
    };
  }

  if (toStatus === 'blocked' && !blockedReason) {
    return { ok: false, error: 'Say why it’s blocked.' };
  }

  const { data: moved, error } = await supabase
    .from('content_items')
    .update({
      status: toStatus,
      blocked_reason: toStatus === 'blocked' ? blockedReason : null,
      position: positionBetween(beforePosition, afterPosition),
    })
    .eq('id', itemId)
    .select('id');

  if (error) return { ok: false, error: friendly(error.message) };

  // RLS filters a forbidden update out rather than failing it, so "no error" is not the
  // same as "it happened".
  if (!moved || moved.length === 0) {
    return { ok: false, error: 'Only Nads can move items on the board.' };
  }

  revalidatePath('/board');
  revalidatePath('/calendar');
  return { ok: true };
}

const scheduleSchema = z.object({
  itemId: z.string().uuid(),
  publishAt: z.string().datetime({ offset: true }).nullable(),
});

/** Sets the publish date from the Calendar. */
export async function setPublishAt(input: z.infer<typeof scheduleSchema>): Promise<ActionResult> {
  const parsed = scheduleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Invalid date.' };

  const supabase = await createClient();
  const { data: updated, error } = await supabase
    .from('content_items')
    .update({ publish_at: parsed.data.publishAt })
    .eq('id', parsed.data.itemId)
    .select('id');

  if (error) return { ok: false, error: friendly(error.message) };
  if (!updated || updated.length === 0) {
    return { ok: false, error: 'Only Nads can reschedule.' };
  }

  revalidatePath('/board');
  revalidatePath('/calendar');
  return { ok: true };
}

const itemSchema = z.object({
  title: z.string().trim().min(1).max(200),
  format: z.string().trim().min(1).max(40),
  channels: z.array(z.string().trim().min(1).max(40)).max(10),
  pillar_id: z.string().uuid().nullable(),
  campaign_tag: z.string().trim().max(80).nullable(),
  assignee_id: z.string().uuid().nullable(),
  publish_at: z.string().datetime({ offset: true }).nullable(),
  delivery_due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  brief: z.string().trim().max(5000).nullable(),
});

export type ItemInput = z.infer<typeof itemSchema>;

/** Nads adds an item to the plan. It starts in Planned; the Operator picks it up from there. */
export async function createItem(input: ItemInput): Promise<ActionResult & { id?: string }> {
  const parsed = itemSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Check the title, dates and channels.' };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const { data, error } = await supabase
    .from('content_items')
    .insert({ ...parsed.data, created_by: user.id })
    .select('id')
    .single();

  if (error || !data) {
    return {
      ok: false,
      error: error?.code === '42501' ? 'Only Nads can add items to the plan.' : friendly(error?.message ?? 'Could not create it.'),
    };
  }

  revalidatePath('/board');
  revalidatePath('/calendar');
  return { ok: true, id: data.id };
}

const updateSchema = itemSchema.partial().extend({ itemId: z.string().uuid() });

/** Nads edits an item's plan fields. Creatives can't: RLS returns no rows for them. */
export async function updateItem(input: z.infer<typeof updateSchema>): Promise<ActionResult> {
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Invalid update.' };

  const { itemId, ...fields } = parsed.data;
  const supabase = await createClient();

  const { data: updated, error } = await supabase
    .from('content_items')
    .update(fields)
    .eq('id', itemId)
    .select('id');

  if (error) return { ok: false, error: friendly(error.message) };
  if (!updated || updated.length === 0) {
    return { ok: false, error: 'Only Nads can edit the plan.' };
  }

  revalidatePath('/board');
  revalidatePath(`/items/${itemId}`);
  return { ok: true };
}
