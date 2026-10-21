'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Undo2 } from 'lucide-react';
import { approveItems, requestChanges } from '@/app/actions/approvals';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { ReviewKind } from '@/lib/types';

/** Approve or send back one item. Batch approval lives on the Review screen. */
export function ReviewActions({ itemId, kind }: { itemId: string; kind: ReviewKind }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  function approve() {
    startTransition(async () => {
      const result = await approveItems({ itemIds: [itemId], kind });
      setError(result.ok ? null : (result.errors?.[0]?.error ?? result.error ?? 'Not approved.'));
      router.refresh();
    });
  }

  function sendBack() {
    startTransition(async () => {
      const result = await requestChanges({ itemId, kind, comment: note });
      if (!result.ok) {
        setError(result.error ?? 'Not sent.');
        return;
      }
      setNote('');
      setAsking(false);
      setError(null);
      router.refresh();
    });
  }

  return (
    <section className="mt-4 rounded-lg border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Waiting on your {kind} review</span>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" disabled={pending} onClick={() => setAsking((v) => !v)}>
            <Undo2 className="h-4 w-4" />
            Request changes
          </Button>
          <Button size="sm" disabled={pending} onClick={approve}>
            <Check className="h-4 w-4" />
            Approve
          </Button>
        </div>
      </div>

      {asking ? (
        <div className="mt-3 space-y-2">
          <Textarea
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={kind === 'copy' ? 'What should Claude change?' : 'What should change in the creative?'}
          />
          <div className="flex justify-end">
            <Button size="sm" disabled={pending || !note.trim()} onClick={sendBack}>
              Send back
            </Button>
          </div>
        </div>
      ) : null}

      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
