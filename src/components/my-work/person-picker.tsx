'use client';

import { useRouter } from 'next/navigation';
import { selectClass } from '@/components/ui/dialog';

/** Nads looks at anyone's My Work. */
export function PersonPicker({ people, value }: { people: { id: string; name: string }[]; value: string }) {
  const router = useRouter();
  return (
    <select
      aria-label="Whose work"
      className={`${selectClass} w-48`}
      value={value}
      onChange={(e) => router.push(`/my-work?person=${e.target.value}`)}
    >
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}
