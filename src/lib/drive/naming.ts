export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

export function fileExtension(fileName: string, mimeType?: string | null): string {
  const fromName = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  if (fromName && /^[a-z0-9]{1,5}$/.test(fromName)) return fromName;

  const fromMime: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
    'application/pdf': 'pdf',
  };

  return fromMime[mimeType ?? ''] ?? 'bin';
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * The item's folder path under its person's folder (spec Section 6):
 *   <YYYY>/<MM Month>/<item-slug>/{Drafts,Final}
 *
 * Dated by delivery, then publish, so a folder sits in the month the work is made. An
 * item with neither goes under "Undated" rather than today's month, so the folder never
 * implies a date nobody agreed.
 */
export function itemFolderPath(item: {
  title: string;
  delivery_due: string | null;
  publish_at: string | null;
}): string[] {
  const slug = itemSlug(item.title);
  const date = item.delivery_due ?? item.publish_at?.slice(0, 10) ?? null;
  if (!date) return ['Undated', slug];

  const [year, month] = date.split('-');
  return [year, `${month} ${MONTHS[Number(month) - 1]}`, slug];
}

export function itemSlug(title: string): string {
  return slugify(title) || 'untitled';
}

/** On creative approval the file is renamed to `<item-slug>_final.<ext>`. */
export function finalFileName(title: string, originalFileName: string, mimeType?: string | null): string {
  return `${itemSlug(title)}_final.${fileExtension(originalFileName, mimeType)}`;
}
