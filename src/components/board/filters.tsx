'use client';

import { Button } from '@/components/ui/button';
import type { Profile } from '@/lib/types';

export function BoardFilters({
  people,
  active,
  onChange,
  action,
}: {
  people: Profile[];
  active: { mine?: string; person?: string };
  onChange: (key: string, value: string | null) => void;
  action?: React.ReactNode;
}) {
  const creatives = people.filter((p) => p.role === 'creative');

  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
      <Button
        size="sm"
        variant={active.mine === '1' ? 'default' : 'outline'}
        onClick={() => onChange('mine', active.mine === '1' ? null : '1')}
      >
        Mine
      </Button>

      <span className="mx-1 h-5 w-px bg-border" aria-hidden />

      <Button size="sm" variant={!active.person ? 'secondary' : 'ghost'} onClick={() => onChange('person', null)}>
        Everyone
      </Button>

      {creatives.map((person) => (
        <Button
          key={person.id}
          size="sm"
          variant={active.person === person.id ? 'secondary' : 'ghost'}
          onClick={() => onChange('person', person.id)}
        >
          {person.full_name?.split(' ')[0] ?? person.email}
        </Button>
      ))}

      {action ? <div className="ml-auto">{action}</div> : null}
    </div>
  );
}
