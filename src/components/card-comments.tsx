'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { postComment, resolveComment } from '@/app/actions/comments';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

interface CommentRow {
  id: string;
  body: string;
  created_at: string;
  resolved: boolean;
  author_operator: boolean;
  author: { id: string; full_name: string | null; avatar_url: string | null } | null;
}

export function CardComments({
  itemId,
  comments,
  canComment,
}: {
  itemId: string;
  comments: CommentRow[];
  canComment: boolean;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  function send() {
    const body = draft.trim();
    if (!body) return;

    startTransition(async () => {
      const result = await postComment({ itemId, body });
      if (!result.ok) {
        setError(result.error ?? 'Could not post that.');
        return;
      }
      setError(null);
      setDraft('');
      router.refresh();
    });
  }

  return (
    <section className="mt-4 rounded-lg border bg-card p-5 shadow-sm">
      <h2 className="text-sm font-semibold">Comments</h2>

      <ul className="mt-3 space-y-3">
        {comments.map((comment) => {
          const name = comment.author_operator ? 'Claude' : (comment.author?.full_name ?? 'Someone');
          return (
            <li key={comment.id} className="flex gap-2.5">
              <Avatar name={name} src={comment.author?.avatar_url} />
              <div className="flex-1">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{name}</span>
                  <span>{formatDistanceToNow(parseISO(comment.created_at))} ago</span>
                  {comment.resolved ? <Badge variant="success">resolved</Badge> : null}

                  {!comment.resolved && canComment ? (
                    <button
                      className="ml-auto underline"
                      onClick={() =>
                        startTransition(async () => {
                          const result = await resolveComment(comment.id);
                          if (!result.ok) setError(result.error ?? 'Not resolved.');
                          router.refresh();
                        })
                      }
                    >
                      Resolve
                    </button>
                  ) : null}
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm">{comment.body}</p>
              </div>
            </li>
          );
        })}

        {comments.length === 0 ? (
          <li className="text-sm text-muted-foreground">No comments yet.</li>
        ) : null}
      </ul>

      {canComment ? (
        <div className="mt-4 space-y-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add a comment. Use @name to pull someone in."
          />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end">
            <Button size="sm" disabled={!draft.trim()} onClick={send}>
              Post
            </Button>
          </div>
        </div>
      ) : error ? (
        <p className="mt-2 text-sm text-destructive">{error}</p>
      ) : null}
    </section>
  );
}
