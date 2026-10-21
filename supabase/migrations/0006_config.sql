-- Kurama :: starting configuration
--
-- Everything here is data Nads can change in Settings afterwards. Idempotent: re-running
-- never overwrites what he has changed.

-- ---------------------------------------------------------------- who can sign in (spec Section 3)

insert into allowed_signins (kind, value, default_role) values
  ('email',  'nadeem@creatorflow.com.au', 'director'),
  ('domain', 'creatorflow.com.au',        'creative'),
  ('email',  'janith@roar.global',        'creative')
on conflict (kind, value) do nothing;

-- ---------------------------------------------------------------- settings

insert into settings (key, value) values
  -- spec Section 6. The "Creative Team" folder and one folder per person, keyed by email.
  -- claude_folder_id is filled in once Nads has created the Claude folder.
  ('drive', jsonb_build_object(
     'root_folder_id', '1qxq33PjISjXwXtoizzF049wKZqfrySN9',
     'claude_folder_id', null,
     'person_folders', jsonb_build_object(
       'ayesha.w@creatorflow.com.au', '1XqZPRPgT45fJpLW2x40Es-HengDzqEYh',
       'achintha@creatorflow.com.au', '15TvTHsaEwya7ohU-mfgXcaBObMM-qSF1',
       'janith@roar.global',          '15lXOVzITzGKorU1hRJc0s51j4KcRViTG'
     )
  )),
  ('slack', jsonb_build_object('channel', 'marketing-creative')),
  ('draft_lead_days', jsonb_build_object('social', 7, 'newsletter', 3)),
  -- spec Section 4, Home → Targets pace.
  ('targets', jsonb_build_object(
     'meta_purchases_aud_per_month', 30000,
     'meta_roas', 8,
     'email_active_client_purchase_rate', 0.30
  )),
  ('klaviyo_audience_presets', '[]'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- reminders (spec Section 7, Appendix B)

insert into reminder_rules (key, name, trigger, template) values
  ('assigned', 'Item assigned', '{"event": "assigned"}',
   'Hey {first_name}, new one for you: *{title}* ({format}). Delivery due {delivery_due}. Brief: {link}'),
  ('due_3d', 'Due in 3 days, nothing uploaded', '{"days_before_due": 3, "only_if_no_upload": true}',
   'Heads up {first_name}, *{title}* is due {delivery_due}. {link}'),
  ('due_1d', 'Due tomorrow', '{"days_before_due": 1}',
   '*{title}* is due tomorrow. Drop it in your Drafts folder or upload here: {link}'),
  ('overdue', 'Overdue', '{"overdue": true}',
   '*{title}* was due {delivery_due}. Can you share an ETA? {link}'),
  ('changes', 'Changes requested', '{"event": "changes_requested"}',
   'Nads left feedback on *{title}*: "{comment_excerpt}" {link}'),
  ('monday', 'Monday 9:00 Colombo: the team''s week',
   '{"weekly": {"isodow": 1, "time": "09:00", "tz": "Asia/Colombo"}, "to": "channel"}',
   'This week: {n} deliveries. {per_person_list} Full plan: {calendar_link}')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- pillars (spec Section 10.2)

insert into pillars (name, audience, sub_type, cadence, skills) values
  ('Fresh Creator Faces',      'clients',  null, 'Every Wed',
     array['cf-fresh-faces-weekly', 'convert-email-design-to-klaviyo']),
  ('Concierge Promo',          'clients',  null, 'Per plan',  array['marketing:email-sequence', 'cf-pricing']),
  ('Edits Promo',              'clients',  null, 'Per plan',  array['marketing:email-sequence', 'cf-pricing']),
  ('Audience Promo',           'clients',  null, 'Per plan',  array['marketing:email-sequence', 'cf-pricing']),
  ('Product feature launches', 'clients',  'Platform updates, maintenance and notices', 'Ad hoc', array['marketing:email-sequence']),
  ('Product feature launches', 'clients',  'Feature announcements', 'Ad hoc', array['marketing:email-sequence']),
  ('Automated flows',          'clients',  'Welcome Series: Clients', 'Always on (Klaviyo)', array['marketing:email-sequence']),
  ('Promo campaigns',          'clients',  'BFCM', 'Annual', array['marketing:email-sequence', 'cf-pricing']),
  ('Promo campaigns',          'clients',  'Quarter-based', 'Quarterly', array['marketing:email-sequence', 'cf-pricing']),
  ('Promo campaigns',          'clients',  'Financial Year', 'Annual', array['marketing:email-sequence', 'cf-pricing']),
  ('Promo campaigns',          'clients',  'Holiday-based', 'Per holiday', array['marketing:email-sequence', 'cf-pricing']),
  ('Creator Tips by Calan',    'creators', null, 'Every Fri', array['marketing:email-sequence']),
  ('Brief Shoutout',           'creators', null, 'When a brief is published', array['brief-shout-out-newsletter-style']),
  ('Top-Rated Review',         'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Testimonial',              'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('UGC Video',                'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Concierge',                'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Audience',                 'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Seasonal',                 'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets'])
on conflict (name, sub_type) do nothing;
