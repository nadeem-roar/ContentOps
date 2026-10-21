# Kurama: rules for Claude Code

- Spec: KURAMA_IMPLEMENTATION.md is the source of truth. Build v1 only; Section 12 is out of scope unless Nads asks.
- Starts from the ContentOps codebase. Write docs/GAP_ANALYSIS.md first and get Nads's OK.
- Stack: Next.js App Router, TypeScript, Tailwind, shadcn/ui, Supabase (Postgres/Auth/pg_cron), npm. No ORM.
- Files: Google Drive only (Creative Team folder IDs in settings). Never Supabase Storage.
- The app never calls AI models, Klaviyo, Postiz, CreatorFlow or Meta. It holds only Supabase, Google Drive and Slack bot credentials.
- The Operator uses only op_* SECURITY DEFINER functions. They can't approve or move items out of "your_review". Approvals require a director auth.uid() (trigger). Test all of it.
- Sign-in allow-list: creatorflow.com.au domain (includes Ayesha), janith@roar.global.
- Every feature must reduce Nads's clicks. If unsure, leave it out and ask.
- Never commit secrets or .env files. Synthetic seed data locally. Tests: backend logic only.
- Deploy: Roar AI project ContentOps; repo nadeem-roar/ContentOps (confirmed by Nads).
