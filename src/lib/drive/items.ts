import type { SupabaseClient } from '@supabase/supabase-js';
import { ensureFolderPath, ensureItemSubfolders } from './client';
import { itemFolderPath } from './naming';

export interface DriveSettings {
  root_folder_id: string;
  claude_folder_id: string | null;
  person_folders: Record<string, string>;
}

export async function getDriveSettings(admin: SupabaseClient): Promise<DriveSettings> {
  const { data, error } = await admin.from('settings').select('value').eq('key', 'drive').single();
  if (error || !data) throw new Error('Drive settings are missing. Set them in Settings.');

  const value = data.value as DriveSettings;
  if (!value.root_folder_id) throw new Error('Drive root folder is not set. Set it in Settings.');
  return value;
}

export interface ItemFolders {
  itemFolderId: string;
  draftsFolderId: string;
  finalFolderId: string;
}

/**
 * Finds or creates an item's folders (spec Section 6):
 *   <person folder>/<YYYY>/<MM Month>/<item-slug>/{Drafts,Final}
 *
 * The person is the assignee. Unassigned work (newsletters the Operator builds) goes under
 * the Claude folder, falling back to the Creative Team root if that is not set yet.
 *
 * Takes the service-role client: a creative uploading cannot write content_items, but the
 * folder id still has to be remembered on the item.
 */
export async function ensureItemFolders(admin: SupabaseClient, itemId: string): Promise<ItemFolders> {
  const { data: item, error } = await admin
    .from('content_items')
    .select('id, title, delivery_due, publish_at, drive_folder_id, assignee:profiles!content_items_assignee_id_fkey ( drive_folder_id )')
    .eq('id', itemId)
    .single();

  if (error || !item) throw new Error('Item not found.');

  const settings = await getDriveSettings(admin);
  const assignee = item.assignee as unknown as { drive_folder_id: string | null } | null;
  const parent = assignee?.drive_folder_id ?? settings.claude_folder_id ?? settings.root_folder_id;

  const itemFolderId = await ensureFolderPath(parent, itemFolderPath(item));
  const { draftsFolderId, finalFolderId } = await ensureItemSubfolders(itemFolderId);

  if (item.drive_folder_id !== itemFolderId) {
    await admin.from('content_items').update({ drive_folder_id: itemFolderId }).eq('id', itemId);
  }

  return { itemFolderId, draftsFolderId, finalFolderId };
}
