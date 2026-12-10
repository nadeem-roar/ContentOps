'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';

const askSchema = z.object({
  request: z.string().trim().min(1).max(5000),
  itemId: z.string().uuid().nullable().optional(),
});

/**
 * Files an Ask-box request as an Operator task. Only Nads can (RLS). Claude picks it up on
 * its next pass and answers in the thread.
 */
export async function createAsk(input: z.infer<typeof askSchema>) {
  const parsed = askSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: 'Say what you need first.' };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: 'Not signed in.' };

  const { data: task, error } = await supabase
    .from('operator_tasks')
    .insert({
      kind: 'ask',
      status: 'queued',
      request: parsed.data.request,
      item_id: parsed.data.itemId ?? null,
      created_by: user.id,
    })
    .select('id')
    .single();

  if (error || !task) {
    return {
      ok: false as const,
      error: error?.code === '42501' ? 'Only Nads can ask Claude.' : (error?.message ?? 'Could not file that.'),
    };
  }

  revalidatePath('/ask');
  return { ok: true as const, id: task.id as string };
}

const replySchema = z.object({
  taskId: z.string().uuid(),
  body: z.string().trim().min(1).max(5000),
});

/**
 * Nads writes in an Ask thread. If the request had finished (answered, or waiting on him),
 * a trigger puts it back in Claude's queue, so there is nothing else to click.
 */
export async function replyToAsk(input: z.infer<typeof replySchema>) {
  const parsed = replySchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: 'Reply cannot be empty.' };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: 'Not signed in.' };

  const { error } = await supabase.from('task_messages').insert({
    task_id: parsed.data.taskId,
    body: parsed.data.body,
    author_id: user.id,
  });

  if (error) {
    return {
      ok: false as const,
      error: error.code === '42501' ? 'Only Nads can reply in Ask threads.' : error.message,
    };
  }

  revalidatePath('/ask');
  revalidatePath(`/ask/${parsed.data.taskId}`);
  return { ok: true as const };
}
