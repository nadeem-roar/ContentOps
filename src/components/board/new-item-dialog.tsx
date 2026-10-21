'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { createItem } from '@/app/actions/board';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  selectClass,
} from '@/components/ui/dialog';
import { SYDNEY, zonedTimeToIso } from '@/lib/dates';
import { CHANNELS, FORMATS } from '@/lib/pipeline';
import type { Pillar, Profile } from '@/lib/types';

function pillarLabel(p: Pillar) {
  return p.sub_type && p.sub_type !== 'Social' ? `${p.name}: ${p.sub_type}` : p.name;
}

export function NewItemDialog({ people, pillars }: { people: Profile[]; pillars: Pillar[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [pillarId, setPillarId] = useState('');
  const [campaignTag, setCampaignTag] = useState('');
  const [channels, setChannels] = useState<string[]>(['instagram']);
  const [format, setFormat] = useState<string>('static');
  const [assigneeId, setAssigneeId] = useState('');
  const [publishAt, setPublishAt] = useState('');
  const [deliveryDue, setDeliveryDue] = useState('');
  const [brief, setBrief] = useState('');

  const creatives = people.filter((p) => p.role === 'creative');

  function reset() {
    setTitle('');
    setPillarId('');
    setCampaignTag('');
    setChannels(['instagram']);
    setFormat('static');
    setAssigneeId('');
    setPublishAt('');
    setDeliveryDue('');
    setBrief('');
    setError(null);
  }

  function toggleChannel(channel: string) {
    setChannels((current) =>
      current.includes(channel) ? current.filter((c) => c !== channel) : [...current, channel],
    );
  }

  function submit() {
    if (!title.trim()) {
      setError('Give it a title.');
      return;
    }

    startTransition(async () => {
      const result = await createItem({
        title,
        format,
        channels,
        pillar_id: pillarId || null,
        campaign_tag: campaignTag.trim() || null,
        assignee_id: assigneeId || null,
        publish_at: publishAt ? zonedTimeToIso(publishAt, SYDNEY) : null,
        delivery_due: deliveryDue || null,
        brief: brief.trim() || null,
      });

      if (!result.ok) {
        setError(result.error ?? 'Could not add it.');
        return;
      }

      reset();
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="h-4 w-4" />
          New item
        </Button>
      </DialogTrigger>

      <DialogContent>
        <DialogHeader>
          <DialogTitle>New item</DialogTitle>
          <DialogDescription>
            It starts in Planned. Claude drafts the copy and brief ahead of the delivery date.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <Field label="Title">
            <Input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Concierge carousel: November"
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Pillar">
              <select className={selectClass} value={pillarId} onChange={(e) => setPillarId(e.target.value)}>
                <option value="">None</option>
                {pillars.map((p) => (
                  <option key={p.id} value={p.id}>
                    {pillarLabel(p)}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Campaign tag" hint="Optional, e.g. BFCM-2026.">
              <Input value={campaignTag} onChange={(e) => setCampaignTag(e.target.value)} />
            </Field>
          </div>

          <Field label="Channels">
            <div className="flex flex-wrap gap-1.5">
              {CHANNELS.map((channel) => (
                <Button
                  key={channel}
                  type="button"
                  size="sm"
                  variant={channels.includes(channel) ? 'secondary' : 'outline'}
                  onClick={() => toggleChannel(channel)}
                >
                  {channel}
                </Button>
              ))}
            </div>
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Format">
              <select className={selectClass} value={format} onChange={(e) => setFormat(e.target.value)}>
                {FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Assignee" hint="Leave empty for work Claude builds itself.">
              <select className={selectClass} value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
                <option value="">Claude</option>
                {creatives.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name ?? p.email}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Delivery due">
              <Input type="date" value={deliveryDue} onChange={(e) => setDeliveryDue(e.target.value)} />
            </Field>
            <Field label="Publish (Sydney time)">
              <Input type="datetime-local" value={publishAt} onChange={(e) => setPublishAt(e.target.value)} />
            </Field>
          </div>

          <Field label="Notes for the brief" hint="Optional. Claude writes the full brief.">
            <Textarea value={brief} onChange={(e) => setBrief(e.target.value)} className="min-h-[60px]" />
          </Field>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={pending}>
            {pending ? 'Adding…' : 'Add to plan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
