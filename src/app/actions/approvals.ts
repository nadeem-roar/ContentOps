'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';

export interface ApprovalResult {
  ok: boolean;
  approved?: number;
  /** Per-item refusals, so a batch reports which ones didn't go through. */
  errors?: { itemId: string; error: string }[];
  error?: string;
}

function friendly(message: string): string {
  return message.startsWith('Kurama: ') ? message.slice('Kurama: '.length) : message;
}

const approveSchema = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(100),
  kind: z.enum(['copy', 'creative']),
});

/**
 * Approves one or many items. Each is its own insert, so one item that has moved on since
 * the page loaded doesn't stop the rest. Who may approve, what is pinned and where the
 * item goes next are all decided in the database (check_approval / apply_approval).
 */
export async function approveItems(input: z.infer<typeof approveSchema>): Promise<ApprovalResult> {
  const parsed = approveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Nothing selected.' };

  const supabase = await createClient();
  const errors: { itemId: string; error: string }[] = [];
  let approved = 0;

  for (const itemId of parsed.data.itemIds) {
    const { error } = await supabase
      .from('approvals')
      .insert({ item_id: itemId, kind: parsed.data.kind, decision: 'approved' });

    if (error) errors.push({ itemId, error: friendly(error.message) });
    else approved += 1;
  }

  revalidatePath('/board');
  revalidatePath('/review');
  return { ok: errors.length === 0, approved, errors };
}

const changesSchema = z.object({
  itemId: z.string().uuid(),
  kind: z.enum(['copy', 'creative']),
  comment: z.string().trim().min(1).max(5000),
});

/** Sends an item back with a note. The note also lands as a comment the assignee sees. */
export async function requestChanges(input: z.infer<typeof changesSchema>): Promise<ApprovalResult> {
  const parsed = changesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Say what needs changing.' };

  const supabase = await createClient();
  const { error } = await supabase.from('approvals').insert({
    item_id: parsed.data.itemId,
    kind: parsed.data.kind,
    decision: 'changes_requested',
    comment: parsed.data.comment,
  });

  if (error) return { ok: false, error: friendly(error.message) };

  revalidatePath('/board');
  revalidatePath('/review');
  revalidatePath(`/items/${parsed.data.itemId}`);
  return { ok: true };
}
