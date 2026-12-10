'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { Paperclip } from 'lucide-react';
import { replyToAsk } from '@/app/actions/ask';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { AskStatus } from '@/components/ask/ask-status';

interface Attachment {
  name?: string;
  url?: string;
  drive_file_id?: string;
}

export interface ThreadMessage {
  id: string;
  body: string;
  attachments: Attachment[] | null;
  author_operator: boolean;
  created_at: string;
  author: { full_name: string | null; avatar_url: string | null } | null;
}

/** Only http(s) links are rendered; anything else in an attachment is shown as text. */
function safeUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function attachmentUrl(a: Attachment): string | null {
  return safeUrl(a.url) ?? (a.drive_file_id ? `https://drive.google.com/file/d/${encodeURIComponent(a.drive_file_id)}/view` : null);
}

function Bubble({
  name,
  avatar,
  when,
  body,
  attachments,
}: {
  name: string;
  avatar?: string | null;
  when: string;
  body: string;
  attachments?: Attachment[] | null;
}) {
  return (
    <li className="flex gap-3">
      <Avatar name={name} src={avatar} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{name}</span>
          <span>{formatDistanceToNow(parseISO(when))} ago</span>
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words text-sm">{body}</p>
        {attachments && attachments.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-2">
            {attachments.map((a, i) => {
              const href = attachmentUrl(a);
              const label = a.name ?? href ?? 'Attachment';
              return (
                <li key={i}>
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-accent"
                    >
                      <Paperclip className="h-3 w-3" aria-hidden /> {label}
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground">
                      <Paperclip className="h-3 w-3" aria-hidden /> {label}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

export function AskThread({
  taskId,
  request,
  createdAt,
  status,
  question,
  summary,
  messages,
}: {
  taskId: string;
  request: string;
  createdAt: string;
  status: AskStatus;
  question: string | null;
  summary: string | null;
  messages: ThreadMessage[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function send() {
    const body = draft.trim();
    if (!body || pending) return;
    startTransition(async () => {
      const result = await replyToAsk({ taskId, body });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setDraft('');
      router.refresh();
    });
  }

  const finished = status === 'done' || status === 'failed' || status === 'needs_nads';
  const placeholder =
    status === 'needs_nads'
      ? 'Answer Claude. Sending puts the request back in its queue.'
      : finished
        ? 'Follow up. Sending puts the request back in Claude’s queue.'
        : 'Add to the request. Claude sees it on its next pass.';

  return (
    <section className="mt-4">
      <ul className="space-y-5 rounded-lg border bg-card p-5">
        <Bubble name="You" when={createdAt} body={request} />
        {messages.map((m) => (
          <Bubble
            key={m.id}
            name={m.author_operator ? 'Claude' : (m.author?.full_name ?? 'You')}
            avatar={m.author_operator ? null : m.author?.avatar_url}
            when={m.created_at}
            body={m.body}
            attachments={m.attachments}
          />
        ))}
      </ul>

      {status === 'needs_nads' && question ? (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-800 dark:bg-amber-950/40">
          <p className="font-medium">Claude needs your answer</p>
          <p className="mt-1 whitespace-pre-wrap">{question}</p>
        </div>
      ) : null}
      {status === 'done' && summary ? (
        <p className="mt-3 text-sm text-muted-foreground">Summary: {summary}</p>
      ) : null}

      <div className="mt-4 grid gap-2">
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
          rows={3}
          placeholder={placeholder}
          maxLength={5000}
          autoFocus={status === 'needs_nads'}
        />
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="flex justify-end">
          <Button onClick={send} disabled={!draft.trim() || pending}>
            {pending ? 'Sending…' : 'Send'}
          </Button>
        </div>
      </div>
    </section>
  );
}
