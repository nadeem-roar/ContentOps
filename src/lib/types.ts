// Hand-written to match supabase/migrations. Replace with `npm run db:types` output once
// the schema is applied to the project.

export type UserRole = 'director' | 'creative';

export type ItemStatus =
  | 'planned'
  | 'drafting'
  | 'your_review'
  | 'in_production'
  | 'ready'
  | 'live'
  | 'blocked'
  | 'cancelled';

export type ReviewKind = 'copy' | 'creative';

export type ApprovalDecision = 'approved' | 'changes_requested';

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  role: UserRole;
  slack_user_id: string | null;
  drive_folder_id: string | null;
  active: boolean;
}

export interface Pillar {
  id: string;
  name: string;
  audience: 'clients' | 'creators';
  sub_type: string | null;
  cadence: string | null;
  skills: string[];
  active: boolean;
}

/** {klaviyo_template, klaviyo_campaign, postiz_post, canva, live_url, scheduled_at} */
export type ItemLinks = Partial<
  Record<'klaviyo_template' | 'klaviyo_campaign' | 'postiz_post' | 'canva' | 'live_url' | 'scheduled_at', string>
>;

export interface ContentItem {
  id: string;
  title: string;
  pillar_id: string | null;
  campaign_tag: string | null;
  format: string;
  channels: string[];
  publish_at: string | null;
  delivery_due: string | null;
  recurring_item_id: string | null;
  assignee_id: string | null;
  status: ItemStatus;
  review_kind: ReviewKind | null;
  blocked_reason: string | null;
  brief: string | null;
  approved_copy: string | null;
  approved_meta: Record<string, unknown> | null;
  approved_version_id: string | null;
  drive_folder_id: string | null;
  links: ItemLinks;
  source_sheet_ref: Record<string, unknown> | null;
  position: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CriticFlag {
  code: string;
  message: string;
}

export interface ContentVersion {
  id: string;
  item_id: string;
  copy: string | null;
  meta: Record<string, unknown>;
  brief: string | null;
  flags: CriticFlag[];
  author_operator: boolean;
  author_id: string | null;
  created_at: string;
}

export interface Asset {
  id: string;
  item_id: string;
  version: number;
  drive_file_id: string | null;
  file_name: string;
  mime: string | null;
  size_bytes: number | null;
  web_view_link: string | null;
  thumbnail_link: string | null;
  uploaded_by: string | null;
  is_final: boolean;
  drive_parent_id: string | null;
  filed_at: string | null;
  filing_error: string | null;
  filing_attempts: number;
  created_at: string;
}

/** A row of the item_cards view. */
export interface ItemCard extends ContentItem {
  assignee_name: string | null;
  assignee_avatar_url: string | null;
  pillar_name: string | null;
  asset_count: number;
  latest_asset_version: number | null;
  has_unfiled_final: boolean | null;
  open_comment_count: number;
  latest_flags: CriticFlag[];
}
