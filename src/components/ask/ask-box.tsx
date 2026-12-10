'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Sparkles } from 'lucide-react';
import { createAsk } from '@/app/actions/ask';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';

const ITEM_PATH = /^\/items\/([0-9a-f-]{36})/i;

/**
 * The Ask box: a button in the nav and ⌘K / Ctrl+K from any screen. On an item page the
 * request is linked to that item, so Claude gets its brief, copy and comments with it.
 */
export function AskBox() {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState('');
  const [aboutItem, setAboutItem] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const textRef = useRef<HTMLTextAreaElement>(null);

  const itemId = pathname.match(ITEM_PATH)?.[1] ?? null;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((was) => !was);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setSentId(null);
      setError(null);
      setAboutItem(true);
    }
  }

  function send() {
    const text = request.trim();
    if (!text || pending) return;

    startTransition(async () => {
      const result = await createAsk({ request: text, itemId: aboutItem ? itemId : null });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setRequest('');
      setSentId(result.id);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        className="gap-2 text-muted-foreground"
        aria-label="Ask Claude"
      >
        <Sparkles className="h-4 w-4" aria-hidden />
        <span className="hidden md:inline">Ask Claude</span>
        <kbd className="hidden rounded border bg-muted px-1.5 font-mono text-[10px] md:inline">⌘K</kbd>
      </Button>

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="top-[20%] translate-y-0"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            textRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Ask Claude</DialogTitle>
            <DialogDescription>
              Claude picks this up on its next pass and replies in the thread.
            </DialogDescription>
          </DialogHeader>

          {sentId ? (
            <div className="grid gap-3 text-sm">
              <p>Sent. You&apos;ll find the reply under Ask.</p>
              <div className="flex gap-2">
                <Button asChild size="sm">
                  <Link href={`/ask/${sentId}`} onClick={() => onOpenChange(false)}>
                    Open thread
                  </Link>
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSentId(null)}>
                  Ask something else
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-3">
              <Textarea
                ref={textRef}
                value={request}
                onChange={(e) => setRequest(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    send();
                  }
                }}
                rows={5}
                placeholder="e.g. Pull last month's Meta numbers and suggest three TOF angles"
                maxLength={5000}
              />

              {itemId ? (
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={aboutItem}
                    onChange={(e) => setAboutItem(e.target.checked)}
                  />
                  About this item
                </label>
              ) : null}

              {error ? <p className="text-sm text-destructive">{error}</p> : null}

              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">⌘ Enter to send</span>
                <Button onClick={send} disabled={!request.trim() || pending}>
                  {pending ? 'Sending…' : 'Send'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
