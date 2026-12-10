'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  addAllowed,
  removeAllowed,
  saveDriveFolders,
  saveRecurring,
  setRecurringActive,
  setReminderEnabled,
  setSlackChannel,
  updatePerson,
} from '@/app/actions/settings';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { selectClass } from '@/components/ui/dialog';
import { CHANNELS, FORMATS } from '@/lib/pipeline';

type Result = { ok: true } | { ok: false; error: string };

/** Runs a settings action, refreshes the page, and keeps the error next to the control. */
function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  function run(fn: () => Promise<Result>) {
    setSaved(false);
    start(async () => {
      const result = await fn();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setSaved(true);
      router.refresh();
    });
  }
  return { pending, error, saved, run };
}

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border bg-card p-5 shadow-sm">
      <h2 className="text-sm font-semibold">{title}</h2>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Feedback({ error, saved }: { error: string | null; saved?: boolean }) {
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (saved) return <p className="text-xs text-muted-foreground">Saved.</p>;
  return null;
}

// ---------------------------------------------------------------- people

interface Person {
  id: string;
  full_name: string | null;
  email: string;
  role: 'director' | 'creative';
  active: boolean;
  slack_user_id: string | null;
  drive_folder_id: string | null;
}

export function PeopleSection({ people, meId }: { people: Person[]; meId: string }) {
  return (
    <Card title="People" hint="Everyone who has signed in. Slack ids fill in by themselves the first time a reminder goes out.">
      <ul className="divide-y">
        {people.map((p) => (
          <PersonRow key={p.id} person={p} isMe={p.id === meId} />
        ))}
      </ul>
    </Card>
  );
}

function PersonRow({ person, isMe }: { person: Person; isMe: boolean }) {
  const [role, setRole] = useState(person.role);
  const [active, setActive] = useState(person.active);
  const [slack, setSlack] = useState(person.slack_user_id ?? '');
  const [folder, setFolder] = useState(person.drive_folder_id ?? '');
  const { pending, error, saved, run } = useAction();
  const dirty =
    role !== person.role || active !== person.active || slack !== (person.slack_user_id ?? '') || folder !== (person.drive_folder_id ?? '');

  return (
    <li className="grid gap-2 py-3 sm:grid-cols-[1fr_auto]">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">
          {person.full_name ?? person.email} {isMe ? <span className="text-muted-foreground">(you)</span> : null}
        </p>
        <p className="truncate text-xs text-muted-foreground">{person.email}</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <Input value={slack} onChange={(e) => setSlack(e.target.value)} placeholder="Slack id (auto)" aria-label="Slack user id" />
          <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="Drive folder id" aria-label="Drive folder id" />
        </div>
        <Feedback error={error} saved={saved && !dirty} />
      </div>
      <div className="flex items-start gap-2">
        <select
          className={`${selectClass} w-32`}
          value={role}
          disabled={isMe}
          onChange={(e) => setRole(e.target.value as Person['role'])}
          aria-label="Role"
        >
          <option value="creative">Creative</option>
          <option value="director">Director</option>
        </select>
        <label className="flex h-9 items-center gap-1.5 text-sm">
          <input type="checkbox" checked={active} disabled={isMe} onChange={(e) => setActive(e.target.checked)} />
          Active
        </label>
        <Button
          size="sm"
          disabled={!dirty || pending}
          onClick={() =>
            run(() =>
              updatePerson({
                id: person.id,
                role,
                active,
                slack_user_id: slack.trim() || null,
                drive_folder_id: folder.trim() || null,
              }),
            )
          }
        >
          Save
        </Button>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- allow-list

export function AllowListSection({
  entries,
}: {
  entries: { id: string; kind: 'domain' | 'email'; value: string; default_role: 'director' | 'creative' }[];
}) {
  const [value, setValue] = useState('');
  const [role, setRole] = useState<'creative' | 'director'>('creative');
  const { pending, error, run } = useAction();
  const kind = value.includes('@') ? 'email' : 'domain';

  return (
    <Card title="Who can sign in" hint="A whole domain, or one email. An email entry beats its domain.">
      <ul className="divide-y">
        {entries.map((e) => (
          <li key={e.id} className="flex items-center gap-3 py-2 text-sm">
            <Badge variant="outline">{e.kind}</Badge>
            <span className="flex-1 truncate">{e.value}</span>
            <span className="text-muted-foreground">{e.default_role}</span>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => removeAllowed(e.id))}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Input
          className="min-w-56 flex-1"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="example.com or name@example.com"
          aria-label="Domain or email"
        />
        <select className={`${selectClass} w-32`} value={role} onChange={(e) => setRole(e.target.value as typeof role)} aria-label="Default role">
          <option value="creative">Creative</option>
          <option value="director">Director</option>
        </select>
        <Button
          disabled={!value.trim() || pending}
          onClick={() =>
            run(async () => {
              const r = await addAllowed({ kind, value, default_role: role });
              if (r.ok) setValue('');
              return r;
            })
          }
        >
          Add {kind}
        </Button>
      </div>
      <Feedback error={error} />
    </Card>
  );
}

// ---------------------------------------------------------------- reminders

export function RemindersSection({
  rules,
  channel,
}: {
  rules: { key: string; name: string; enabled: boolean }[];
  channel: string;
}) {
  const [name, setName] = useState(channel);
  const { pending, error, saved, run } = useAction();

  return (
    <Card title="Slack reminders" hint="Sent by Kurama every 15 minutes once the Slack bot token is set. Each one goes out once.">
      <ul className="divide-y">
        {rules.map((r) => (
          <li key={r.key} className="flex items-center justify-between py-2 text-sm">
            <span>{r.name}</span>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={r.enabled}
                disabled={pending}
                onChange={(e) => run(() => setReminderEnabled(r.key, e.target.checked))}
              />
              {r.enabled ? 'On' : 'Off'}
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center gap-2">
        <span className="text-sm text-muted-foreground">#</span>
        <Input className="max-w-xs" value={name} onChange={(e) => setName(e.target.value)} aria-label="Slack channel for the Monday summary" />
        <Button size="sm" disabled={name === channel || pending} onClick={() => run(() => setSlackChannel(name))}>
          Save channel
        </Button>
      </div>
      <Feedback error={error} saved={saved} />
    </Card>
  );
}

// ---------------------------------------------------------------- recurring items

const DAYS = [
  ['MO', 'Mon'],
  ['TU', 'Tue'],
  ['WE', 'Wed'],
  ['TH', 'Thu'],
  ['FR', 'Fri'],
  ['SA', 'Sat'],
  ['SU', 'Sun'],
] as const;
type Day = (typeof DAYS)[number][0];

interface Recurring {
  id: string;
  title: string;
  pillar_id: string | null;
  format: string;
  channels: string[];
  rrule: string;
  publish_time: string;
  lead_days: number;
  assignee_id: string | null;
  active: boolean;
}

export function RecurringSection({
  items,
  pillars,
  people,
}: {
  items: Recurring[];
  pillars: { id: string; name: string; sub_type: string | null }[];
  people: { id: string; name: string }[];
}) {
  const [editing, setEditing] = useState<Recurring | 'new' | null>(null);
  const { pending, error, run } = useAction();
  const daysOf = (rrule: string) => (rrule.split('BYDAY=')[1] ?? '').split(',');

  return (
    <Card title="Recurring items" hint="Kurama creates each one four weeks ahead as a Planned item. Claude drafts it from there.">
      <ul className="divide-y">
        {items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            <span className={`flex-1 ${r.active ? '' : 'text-muted-foreground line-through'}`}>{r.title}</span>
            <span className="text-muted-foreground">
              {DAYS.filter(([d]) => daysOf(r.rrule).includes(d)).map(([, l]) => l).join(', ')} · {r.publish_time.slice(0, 5)}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setRecurringActive(r.id, !r.active))}>
              {r.active ? 'Pause' : 'Resume'}
            </Button>
          </li>
        ))}
      </ul>
      <Feedback error={error} />
      {editing ? (
        <RecurringForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          pillars={pillars}
          people={people}
          onDone={() => setEditing(null)}
        />
      ) : (
        <Button className="mt-3" size="sm" variant="outline" onClick={() => setEditing('new')}>
          Add recurring item
        </Button>
      )}
    </Card>
  );
}

function RecurringForm({
  initial,
  pillars,
  people,
  onDone,
}: {
  initial: Recurring | null;
  pillars: { id: string; name: string; sub_type: string | null }[];
  people: { id: string; name: string }[];
  onDone: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [pillar, setPillar] = useState(initial?.pillar_id ?? '');
  const [format, setFormat] = useState(initial?.format ?? 'static');
  const [channels, setChannels] = useState<string[]>(initial?.channels ?? []);
  const [days, setDays] = useState<Day[]>(
    (initial ? (initial.rrule.split('BYDAY=')[1] ?? '').split(',') : ['WE']) as Day[],
  );
  const [time, setTime] = useState(initial?.publish_time.slice(0, 5) ?? '09:00');
  const [lead, setLead] = useState(initial?.lead_days ?? 2);
  const [assignee, setAssignee] = useState(initial?.assignee_id ?? '');
  const { pending, error, run } = useAction();

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="mt-4 grid gap-3 rounded-md border p-4 text-sm">
      <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title, e.g. Fresh Creator Faces" aria-label="Title" />
      <div className="grid gap-2 sm:grid-cols-3">
        <select className={selectClass} value={pillar} onChange={(e) => setPillar(e.target.value)} aria-label="Pillar">
          <option value="">No pillar</option>
          {pillars.map((p) => (
            <option key={p.id} value={p.id}>
              {p.sub_type && p.sub_type !== 'Social' ? `${p.name}: ${p.sub_type}` : p.name}
            </option>
          ))}
        </select>
        <select className={selectClass} value={format} onChange={(e) => setFormat(e.target.value)} aria-label="Format">
          {FORMATS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <select className={selectClass} value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assignee">
          <option value="">Claude builds it</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-3">
        {CHANNELS.map((c) => (
          <label key={c} className="flex items-center gap-1">
            <input type="checkbox" checked={channels.includes(c)} onChange={() => setChannels(toggle(channels, c))} />
            {c}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {DAYS.map(([d, label]) => (
          <label key={d} className="flex items-center gap-1">
            <input type="checkbox" checked={days.includes(d)} onChange={() => setDays(toggle(days, d))} />
            {label}
          </label>
        ))}
        <label className="flex items-center gap-1.5">
          Publish
          <Input type="time" className="w-28" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
        <label className="flex items-center gap-1.5">
          Delivery
          <Input type="number" min={0} max={30} className="w-16" value={lead} onChange={(e) => setLead(Number(e.target.value))} />
          business days before
        </label>
      </div>
      <Feedback error={error} />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={!title.trim() || days.length === 0 || pending}
          onClick={() =>
            run(async () => {
              const r = await saveRecurring({
                id: initial?.id ?? null,
                title,
                pillar_id: pillar || null,
                format,
                channels,
                days,
                publish_time: time,
                lead_days: lead,
                assignee_id: assignee || null,
              });
              if (r.ok) onDone();
              return r;
            })
          }
        >
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Drive

export function DriveSection({ rootFolderId, claudeFolderId }: { rootFolderId: string; claudeFolderId: string }) {
  const [root, setRoot] = useState(rootFolderId);
  const [claude, setClaude] = useState(claudeFolderId);
  const { pending, error, saved, run } = useAction();

  return (
    <Card
      title="Google Drive"
      hint="The id is the last part of the folder's link: drive.google.com/drive/folders/<id>. Each person's own folder is set under People."
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Creative Team folder
          <Input value={root} onChange={(e) => setRoot(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Claude folder (for Claude&apos;s outputs and unassigned items)
          <Input value={claude} onChange={(e) => setClaude(e.target.value)} placeholder="Not set yet" />
        </label>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button
          size="sm"
          disabled={(root === rootFolderId && claude === claudeFolderId) || pending}
          onClick={() => run(() => saveDriveFolders({ root_folder_id: root.trim(), claude_folder_id: claude.trim() || null }))}
        >
          Save folders
        </Button>
        <Feedback error={error} saved={saved} />
      </div>
    </Card>
  );
}
