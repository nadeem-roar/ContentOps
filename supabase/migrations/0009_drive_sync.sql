-- Kurama :: keeping item folders in step with the plan (spec Section 6).
--
-- An item's Drive folder is <person folder>/<YYYY>/<MM Month>/<item-slug>. When any input
-- to that path changes (assignee, dates, title), the item is flagged and the drive-sync
-- cron creates or moves the folder. The cron clears the flag once Drive matches.

alter table content_items
  add column drive_sync_needed  boolean not null default true,
  -- The item's Drafts/ folder, so the watcher can list many items' drafts in one call.
  add column drafts_folder_id   text,
  add column drive_last_scan_at timestamptz;

create index content_items_drive_sync_idx on content_items (drive_sync_needed) where drive_sync_needed;

create or replace function flag_drive_sync()
returns trigger
language plpgsql
as $$
begin
  if new.assignee_id  is distinct from old.assignee_id
     or new.delivery_due is distinct from old.delivery_due
     or new.publish_at   is distinct from old.publish_at
     or new.title        is distinct from old.title then
    new.drive_sync_needed := true;
  end if;
  return new;
end;
$$;

create trigger content_items_flag_drive_sync
  before update on content_items
  for each row execute function flag_drive_sync();
