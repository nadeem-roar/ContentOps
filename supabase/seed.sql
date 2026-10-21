-- Kurama :: synthetic seed data for local development and a first look.
--
-- Made-up items only. Nothing here comes from the real content calendar, and it must not
-- be run against the production project once real work is in it. Safe to re-run: items are
-- keyed on source_sheet_ref.key.
--
-- Assignees are looked up by email, so run this after the team has signed in once; items
-- for someone who hasn't yet are left unassigned.

with team as (
  select
    (select id from profiles where email = 'ayesha.w@creatorflow.com.au') as ayesha,
    (select id from profiles where email = 'achintha@creatorflow.com.au') as achintha,
    (select id from profiles where email = 'janith@roar.global')          as janith
),
pillar as (
  select name, sub_type, id from pillars
),
today as (
  select (now() at time zone 'Australia/Sydney')::date as d
)
insert into content_items
  (title, pillar_id, format, channels, delivery_due, publish_at, assignee_id, status, brief, source_sheet_ref)
select v.title, p.id, v.format, v.channels,
       t.d + v.due_in, (t.d + v.publish_in + time '09:00') at time zone 'Australia/Sydney',
       v.assignee, v.status::item_status, v.brief, jsonb_build_object('key', 'seed:' || v.key, 'synthetic', true)
from team, today t,
  (values
    ('c1', '[Sample] Concierge carousel: how it works', 'Concierge', 'carousel', array['instagram','facebook'], 2, 5, (select ayesha from team), 'planned',
     'Synthetic. Five slides explaining Concierge in plain steps.'),
    ('c2', '[Sample] Audience creator reel', 'Audience', 'reel', array['instagram','tiktok'], 4, 8, (select achintha from team), 'planned',
     'Synthetic. 20-second reel from a creator''s point of view.'),
    ('c3', '[Sample] Top-rated review static', 'Top-Rated Review', 'static', array['instagram'], 9, 12, (select janith from team), 'planned',
     'Synthetic. Quote card from a made-up 5-star review.'),
    ('c4', '[Sample] Fresh Creator Faces', 'Fresh Creator Faces', 'newsletter', array['email'], 1, 2, null, 'planned',
     'Synthetic. Weekly roundup of newly approved creators.'),
    ('c5', '[Sample] Seasonal story set', 'Seasonal', 'story', array['instagram'], 20, 24, (select ayesha from team), 'planned',
     'Synthetic. Three-frame story for a seasonal moment.')
  ) as v(key, title, pillar_name, format, channels, due_in, publish_in, assignee, status, brief)
left join pillar p on p.name = v.pillar_name and p.sub_type is not distinct from
  case when v.pillar_name in ('Concierge','Audience','Top-Rated Review','Testimonial','UGC Video','Seasonal') then 'Social' end
on conflict ((source_sheet_ref ->> 'key')) where source_sheet_ref ? 'key' do nothing;
