'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { CalendarDays, ClipboardList, Inbox, LayoutGrid, LogOut, Settings, Sparkles } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { AskBox } from '@/components/ask/ask-box';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Profile } from '@/lib/types';

const LINKS = [
  { href: '/my-work', label: 'My Work', icon: ClipboardList },
  { href: '/board', label: 'Board', icon: LayoutGrid },
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
  { href: '/inbox', label: 'Inbox', icon: Inbox },
  { href: '/ask', label: 'Ask', icon: Sparkles, directorOnly: true },
  { href: '/settings', label: 'Settings', icon: Settings, directorOnly: true },
] as const;

export function Nav({
  profile,
  unreadCount,
  waitingAsks,
}: {
  profile: Profile;
  unreadCount: number;
  waitingAsks: number;
}) {
  const pathname = usePathname();
  const isDirector = profile.role === 'director';
  const links = LINKS.filter((link) => !('directorOnly' in link) || isDirector);
  const badges: Record<string, { count: number; label: string }> = {
    '/inbox': { count: unreadCount, label: 'unread' },
    '/ask': { count: waitingAsks, label: 'waiting on you' },
  };
  const router = useRouter();

  async function signOut() {
    await createClient().auth.signOut();
    router.push('/login');
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur">
      <div className="flex h-14 items-center gap-6 px-4">
        <Link href="/" className="text-sm font-semibold tracking-tight">
          Kurama
        </Link>

        <nav className="flex items-center gap-1 overflow-x-auto">
          {links.map(({ href, label, icon: Icon }) => {
            const active = pathname.startsWith(href);
            const badge = badges[href];
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  'relative flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors',
                  active
                    ? 'bg-secondary font-medium text-secondary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                )}
              >
                <Icon className="h-4 w-4" aria-hidden />
                <span className="hidden sm:inline">{label}</span>
                {badge && badge.count > 0 ? (
                  <span
                    className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground"
                    aria-label={`${badge.count} ${badge.label}`}
                  >
                    {badge.count > 99 ? '99+' : badge.count}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-3">
          {isDirector ? <AskBox /> : null}
          <div className="flex items-center gap-2">
            <Avatar name={profile.full_name ?? profile.email} src={profile.avatar_url} />
            <span className="hidden text-sm text-muted-foreground sm:inline">
              {profile.full_name ?? profile.email}
            </span>
          </div>
          <Button variant="ghost" size="icon" onClick={signOut} aria-label="Sign out">
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </header>
  );
}
