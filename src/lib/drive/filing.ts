import type { SupabaseClient } from '@supabase/supabase-js';
import { moveAndRename } from './client';
import { ensureItemFolders } from './items';
import { finalFileName } from './naming';

const MAX_ATTEMPTS = 5;

export interface FilingOutcome {
  assetId: string;
  status: 'filed' | 'failed' | 'skipped';
  driveUrl?: string;
  error?: string;
}

/**
 * Files approved creatives: moves each from the item's Drafts/ folder into Final/ and
 * renames it `<item-slug>_final.<ext>`.
 *
 * Nothing is uploaded or copied here; the bytes have been in Drive since the creative was
 * dropped in. This only moves a pointer, so it is fast and cannot produce a second copy.
 *
 * The queue is "final assets with no filed_at", which makes this safe to run on a timer,
 * safe to run twice, and self-healing after an outage. Assets that have failed
 * MAX_ATTEMPTS times are left alone and surfaced on the item rather than retried forever.
 * Pasted links (Canva, Figma) have no Drive file to move and are marked filed as they are.
 */
export async function fileApprovedAssets(
  admin: SupabaseClient,
  limit = 25,
): Promise<FilingOutcome[]> {
  const { data: pending, error } = await admin
    .from('assets')
    .select('id, item_id, file_name, mime, drive_file_id, drive_parent_id, filing_attempts, item:content_items ( title )')
    .eq('is_final', true)
    .is('filed_at', null)
    .lt('filing_attempts', MAX_ATTEMPTS)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (error) throw error;

  const outcomes: FilingOutcome[] = [];

  for (const asset of pending ?? []) {
    const item = asset.item as unknown as { title: string } | null;

    if (!item) {
      outcomes.push({ assetId: asset.id, status: 'skipped' });
      continue;
    }

    if (!asset.drive_file_id) {
      await admin.from('assets').update({ filed_at: new Date().toISOString() }).eq('id', asset.id);
      outcomes.push({ assetId: asset.id, status: 'skipped' });
      continue;
    }

    try {
      const { finalFolderId } = await ensureItemFolders(admin, asset.item_id);

      const driveUrl = await moveAndRename({
        fileId: asset.drive_file_id,
        fromParentId: asset.drive_parent_id,
        toParentId: finalFolderId,
        name: finalFileName(item.title, asset.file_name, asset.mime),
      });

      await admin
        .from('assets')
        .update({
          drive_parent_id: finalFolderId,
          web_view_link: driveUrl,
          filed_at: new Date().toISOString(),
          filing_error: null,
          // Not incremented: the count gates retries, so it has to mean failures.
        })
        .eq('id', asset.id);

      outcomes.push({ assetId: asset.id, status: 'filed', driveUrl });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      await admin
        .from('assets')
        .update({
          filing_error: message.slice(0, 500),
          filing_attempts: (asset.filing_attempts ?? 0) + 1,
        })
        .eq('id', asset.id);

      outcomes.push({ assetId: asset.id, status: 'failed', error: message });
    }
  }

  return outcomes;
}
