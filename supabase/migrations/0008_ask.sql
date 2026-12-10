-- Kurama :: the Ask box (spec Section 4).
--
-- Nads files a request from any screen. It becomes an operator_tasks row (kind 'ask') that
-- the Operator claims on its next pass and answers into the thread with op_reply. When Nads
-- writes back in a finished thread (an answer to "needs Nads", or a follow-up), the request
-- goes back in the queue by itself, so replying is the only thing he has to do.

-- An ask always says what is being asked.
alter table operator_tasks
  add constraint ask_has_request
  check (kind <> 'ask' or nullif(btrim(request), '') is not null);

-- Nads talks only in Ask threads. Draft and newsletter tasks are the Operator's own
-- bookkeeping; feedback on those goes through comments and approvals.
drop policy "director writes task messages" on task_messages;
create policy "director writes ask messages" on task_messages
  for insert with check (
    is_director()
    and author_id = auth.uid()
    and not author_operator
    and exists (select 1 from operator_tasks t where t.id = task_id and t.kind = 'ask')
  );

-- Nads's message on a finished ask puts it back in the queue. Security definer because
-- signed-in users can't update operator_tasks; the trigger only ever re-queues an ask
-- that has finished, and only for a message Nads wrote.
create or replace function reopen_ask_on_reply()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  reopened uuid;
begin
  if new.author_operator then
    return new;
  end if;

  update operator_tasks
  set status = 'queued', claimed_at = null, finished_at = null, question = null
  where id = new.task_id
    and kind = 'ask'
    and status in ('done', 'needs_nads', 'failed')
  returning id into reopened;

  if reopened is not null then
    perform write_audit('ask_reopened', 'operator_tasks', reopened::text, null,
      jsonb_build_object('message_id', new.id));
  end if;

  return new;
end;
$$;

revoke execute on function reopen_ask_on_reply() from public, anon, authenticated;

create trigger task_messages_reopen_ask
  after insert on task_messages
  for each row execute function reopen_ask_on_reply();

-- The nav badge: asks waiting on Nads's answer.
create or replace function my_waiting_asks()
returns integer
language sql
stable
security invoker
set search_path = public
as $$
  select count(*)::integer from operator_tasks
  where kind = 'ask' and status = 'needs_nads' and is_director();
$$;
