import type { ItemStatus, ReviewKind } from './types';

/** The board's columns, in order. Cancelled items are hidden rather than given a column. */
export const BOARD_STAGES: { status: ItemStatus; label: string }[] = [
  { status: 'planned', label: 'Planned' },
  { status: 'drafting', label: 'Drafting' },
  { status: 'your_review', label: 'Your review' },
  { status: 'in_production', label: 'In production' },
  { status: 'ready', label: 'Ready' },
  { status: 'live', label: 'Live' },
  { status: 'blocked', label: 'Blocked' },
];

export const STATUS_LABELS: Record<ItemStatus, string> = {
  planned: 'Planned',
  drafting: 'Drafting',
  your_review: 'Your review',
  in_production: 'In production',
  ready: 'Ready',
  live: 'Live',
  blocked: 'Blocked',
  cancelled: 'Cancelled',
};

export function statusLabel(status: ItemStatus, reviewKind: ReviewKind | null): string {
  if (status === 'your_review' && reviewKind) {
    return reviewKind === 'copy' ? 'Your review: copy' : 'Your review: creative';
  }
  return STATUS_LABELS[status];
}

/**
 * Whether Nads can drag an item from one status to another on the Board.
 *
 * This only spares him a refused round trip. The database enforces the real rule
 * (only an approval leaves Your review), and Your review is entered by saving a draft
 * or uploading a file, never by dragging.
 */
export function canDrag(from: ItemStatus, to: ItemStatus): boolean {
  if (from === to) return true;
  if (to === 'your_review') return false;
  if (from === 'your_review') return to === 'blocked' || to === 'cancelled';
  return true;
}

export const CHANNELS = [
  'instagram',
  'facebook',
  'linkedin',
  'tiktok',
  'youtube',
  'email',
  'other',
] as const;

export const FORMATS = ['static', 'carousel', 'reel', 'story', 'video', 'newsletter', 'other'] as const;
