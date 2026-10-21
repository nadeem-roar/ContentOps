'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';

const postSchema = z.object({
  itemId: z.string().uuid(),
  body: z.string().trim().min(1).max(5000),
  assetId: z.string().uuid().nullable().optional(),
});

/**
 * Posts a comment. Nads can comment anywhere; a creative only on their own items (RLS).
 * Who gets notified is worked out by a trigger, so it can't be skipped.
 */
export async function postComment(input: z.infer<typeof postSchema>) {
  const parsed = postSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Comment cannot be empty.' };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const { data: comment, error } = await supabase
    .from('comments')
    .insert({
      item_id: parsed.data.itemId,
      body: parsed.data.body,
      asset_id: parsed.data.assetId ?? null,
      author_id: user.id,
    })
    .select('id')
    .single();

  if (error || !comment) {
    return {
      ok: false,
      error: error?.code === '42501' ? 'You can only comment on items assigned to you.' : (error?.message ?? 'Could not post comment.'),
    };
  }

  revalidatePath('/inbox');
  revalidatePath(`/items/${parsed.data.itemId}`);
  return { ok: true, id: comment.id };
}

export async function resolveComment(commentId: string) {
  const supabase = await createClient();

  const { data: updated, error } = await supabase
    .from('comments')
    .update({ resolved: true })
    .eq('id', commentId)
    .select('id, item_id');

  if (error) return { ok: false, error: error.message };

  // RLS filters rather than fails. Without this check the caller would be told a comment
  // was resolved when it was not.
  if (!updated || updated.length === 0) {
    return { ok: false, error: 'Only the person who wrote this comment, or Nads, can resolve it.' };
  }

  revalidatePath('/inbox');
  revalidatePath(`/items/${updated[0].item_id}`);
  return { ok: true };
}

export async function markRead(commentIds: string[]) {
  if (commentIds.length === 0) return { ok: true };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const { error } = await supabase
    .from('comment_recipients')
    .update({ read_at: new Date().toISOString() })
    .eq('profile_id', user.id)
    .is('read_at', null)
    .in('comment_id', commentIds);

  if (error) return { ok: false, error: error.message };

  revalidatePath('/inbox');
  return { ok: true };
}
