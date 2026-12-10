import type { SupabaseClient } from '@supabase/supabase-js';
import { listFilesIn } from './client';
import { ensureItemFolders } from './items';

/** Statuses whose work is still being made, so their folders and Drafts/ matter. */
const ACTIVE = ['planned', 'drafting', 'your_review', 'in_production', 'ready'];

export interface FolderOutcome {
  itemId: string;
  status: 'synced' | 'failed';
  error?: string;
}

/**
 * Creates or moves the Drive folders of items whose path inputs changed (flagged by the
 * database). Bounded per run: after the import a few hundred items may be flagged, and
 * the cron has about 30 seconds; the rest are picked up on the next runs.
 */
export async function syncItemFolders(admin: SupabaseClient, limit = 8): Promise<FolderOutcome[]> {
  const { data: items, error } = await admin
    .from('content_items')
    .select('id')
    .eq('drive_sync_needed', true)
    .in('status', ACTIVE)
    .order('delivery_due', { ascending: true, nullsFirst: false })
    .limit(limit);

  if (error) throw error;

  const outcomes: FolderOutcome[] = [];
  for (const { id } of items ?? []) {
    try {
      await ensureItemFolders(admin, id);
      outcomes.push({ itemId: id, status: 'synced' });
    } catch (err) {
      outcomes.push({ itemId: id, status: 'failed', error: err instanceof Error ? err.message : String(err) });
    }
  }
  return outcomes;
}

export interface DraftsScan {
  scannedItems: number;
  newFiles: number;
  errors: string[];
}

/**
 * The Drafts/ watcher (spec Section 6): a file someone drops into an item's Drafts/ folder
 * in Drive becomes a new version on the item. On an item in production that sends it to
 * Your review (creative), through the same trigger an upload in Kurama uses.
 */
export async function scanDrafts(admin: SupabaseClient): Promise<DraftsScan> {
  const { data: items, error } = await admin
    .from('content_items')
    .select('id, drafts_folder_id')
    .in('status', ACTIVE)
    .not('drafts_folder_id', 'is', null);

  if (error) throw error;
  const result: DraftsScan = { scannedItems: items?.length ?? 0, newFiles: 0, errors: [] };
  if (!items || items.length === 0) return result;

  const itemByFolder = new Map(items.map((i) => [i.drafts_folder_id as string, i.id as string]));
  const files = await listFilesIn([...itemByFolder.keys()]);
  if (files.length === 0) return result;

  const { data: known, error: knownError } = await admin
    .from('assets')
    .select('drive_file_id')
    .in('drive_file_id', files.map((f) => f.id));
  if (knownError) throw knownError;
  const seen = new Set((known ?? []).map((k) => k.drive_file_id));

  const fresh = files.filter((f) => !seen.has(f.id) && f.parentId && itemByFolder.has(f.parentId));
  if (fresh.length === 0) return result;

  const emails = [...new Set(fresh.map((f) => f.modifiedByEmail).filter(Boolean))] as string[];
  const { data: people } = emails.length
    ? await admin.from('profiles').select('id, email').in('email', emails)
    : { data: [] as { id: string; email: string }[] };
  const personByEmail = new Map((people ?? []).map((p) => [p.email, p.id]));

  // One at a time: each insert takes the item's version lock and may move the item.
  for (const f of fresh) {
    const { error: insertError } = await admin.from('assets').insert({
      item_id: itemByFolder.get(f.parentId!)!,
      drive_file_id: f.id,
      drive_parent_id: f.parentId,
      file_name: f.name,
      mime: f.mimeType,
      size_bytes: f.size,
      web_view_link: f.webViewLink,
      thumbnail_link: f.thumbnailLink,
      uploaded_by: f.modifiedByEmail ? (personByEmail.get(f.modifiedByEmail) ?? null) : null,
    });
    // 23505: another run got there first. Anything else is reported.
    if (insertError && insertError.code !== '23505') result.errors.push(`${f.name}: ${insertError.message}`);
    else if (!insertError) result.newFiles += 1;
  }

  await admin
    .from('content_items')
    .update({ drive_last_scan_at: new Date().toISOString() })
    .in('id', [...new Set(fresh.map((f) => itemByFolder.get(f.parentId!)!))]);

  return result;
}
