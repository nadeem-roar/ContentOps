import { formatDistanceToNow, parseISO } from 'date-fns';
import { Badge } from '@/components/ui/badge';

export type AskStatus = 'queued' | 'claimed' | 'done' | 'needs_nads' | 'failed';

const LABELS: Record<AskStatus, { label: string; variant: 'secondary' | 'outline' | 'warning' | 'success' | 'destructive' }> = {
  queued: { label: 'Waiting for Claude', variant: 'outline' },
  claimed: { label: 'Claude is on it', variant: 'secondary' },
  needs_nads: { label: 'Needs your answer', variant: 'warning' },
  done: { label: 'Done', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
};

export function AskStatusBadge({ status }: { status: AskStatus }) {
  const { label, variant } = LABELS[status];
  return <Badge variant={variant}>{label}</Badge>;
}

/**
 * Claude only works while Nads's laptop is on, so an ask can sit queued. Saying when the
 * last pass ran tells him whether to wait or say "Run Kurama" in a chat.
 */
export function OperatorLastRun({ startedAt }: { startedAt: string | null }) {
  if (!startedAt) {
    return <p className="text-xs text-muted-foreground">Claude hasn&apos;t run a pass yet.</p>;
  }
  return (
    <p className="text-xs text-muted-foreground">
      Claude&apos;s last pass: {formatDistanceToNow(parseISO(startedAt))} ago. Say &ldquo;Run Kurama&rdquo; in a
      Claude chat to start one now.
    </p>
  );
}
