'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { LogOut, Users, LayoutDashboard } from 'lucide-react';
import { NotificationBell } from './NotificationBell';
import { Avatar } from '@/components/ui/Avatar';
import { ProfileChangesListener } from './ProfileChangesListener';

interface NavbarProps {
  user?: {
    id?: string;
    display_name: string;
    email: string;
    is_owner: boolean;
    avatar_url?: string | null;
  } | null;
  unreadCount?: number;
}

export function Navbar({ user, unreadCount = 0 }: NavbarProps) {
  const pathname = usePathname();

  // Don't show navbar on auth pages
  const authPages = ['/login', '/set-password', '/reset-password'];
  if (authPages.some((p) => pathname.startsWith(p))) {
    return null;
  }

  return (
    <nav className="sticky top-0 z-40 border-b border-border bg-bg-primary/80 backdrop-blur-md">
      {user && <ProfileChangesListener />}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex h-14 items-center justify-between">
          {/* Left: logo + nav links */}
          <div className="flex items-center gap-6">
            <Link
              href="/dashboard"
              prefetch={true}
              className="text-base font-semibold text-text-primary tracking-tight hover:text-accent transition-colors"
            >
              ColabWithHasan
            </Link>

            {user && (
              <div className="hidden sm:flex items-center gap-1">
                <NavLink
                  href="/dashboard"
                  active={pathname === '/dashboard'}
                  icon={<LayoutDashboard size={16} />}
                >
                  Dashboard
                </NavLink>

                {user.is_owner && (
                  <NavLink
                    href="/admin/users"
                    active={pathname === '/admin/users'}
                    icon={<Users size={16} />}
                  >
                    Users
                  </NavLink>
                )}
              </div>
            )}
          </div>

          {/* Right: notifications, theme toggle, user menu */}
          <div className="flex items-center gap-2">
            {user && (
              <NotificationBell currentUser={user} initialUnreadCount={unreadCount} />
            )}

            <ThemeToggle />

            {user && (
              <div className="flex items-center gap-3 ml-2 pl-2 border-l border-border">
                {/* User info: links to profile settings */}
                <Link
                  href="/settings"
                  prefetch={true}
                  className={`flex items-center gap-2.5 rounded-[var(--radius)] px-1.5 py-1 transition-colors hover:bg-bg-elevated ${
                    pathname === '/settings' ? 'bg-bg-elevated' : ''
                  }`}
                  title="Profile settings"
                  aria-label="Profile settings"
                >
                  <div className="hidden sm:block text-right">
                    <p className="text-sm font-medium text-text-primary leading-tight">
                      {user.display_name}
                    </p>
                    <p className="text-xs text-text-muted leading-tight">
                      {user.is_owner ? 'Owner' : 'Collaborator'}
                    </p>
                  </div>
                  <Avatar name={user.display_name} src={user.avatar_url} size="md" title="Profile settings" />
                </Link>

                {/* Logout */}
                <form action="/auth/signout" method="POST">
                  <button
                    type="submit"
                    className="btn btn-icon btn-ghost text-text-muted hover:text-danger"
                    aria-label="Sign out"
                  >
                    <LogOut size={16} />
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}

// Internal nav link component
function NavLink({
  href,
  active,
  icon,
  children,
}: {
  href: string;
  active: boolean;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      prefetch={true}
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius)] text-sm font-medium transition-colors ${
        active
          ? 'bg-bg-elevated text-text-primary'
          : 'text-text-secondary hover:text-text-primary hover:bg-bg-elevated'
      }`}
    >
      {icon}
      {children}
    </Link>
  );
}
