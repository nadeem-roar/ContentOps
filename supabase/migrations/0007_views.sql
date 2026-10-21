-- Kurama :: read models
-- One query for the board, calendar and My Work instead of N+1 count round trips.

create or replace view item_cards
with (security_invoker = true)
as
select
  i.*,
  p.full_name   as assignee_name,
  p.avatar_url  as assignee_avatar_url,
  pl.name       as pillar_name,
  coalesce(a.asset_count, 0)      as asset_count,
  a.latest_asset_version,
  a.has_unfiled_final,
  coalesce(cm.open_comments, 0)   as open_comment_count,
  -- Critic flags on the newest draft, so Review can show them without opening the item.
  coalesce(v.flags, '[]'::jsonb)  as latest_flags
from content_items i
left join profiles p  on p.id = i.assignee_id
left join pillars  pl on pl.id = i.pillar_id
left join lateral (
  select
    count(*)                                  as asset_count,
    max(x.version)                            as latest_asset_version,
    bool_or(x.is_final and x.filed_at is null) as has_unfiled_final
  from assets x where x.item_id = i.id
) a on true
left join lateral (
  select count(*) as open_comments
  from comments c where c.item_id = i.id and not c.resolved
) cm on true
left join lateral (
  select cv.flags from content_versions cv
  where cv.item_id = i.id
  order by cv.created_at desc, cv.id desc limit 1
) v on true;

comment on view item_cards is
  'Read model for Board, Calendar and My Work. security_invoker keeps RLS on the base tables in force.';
