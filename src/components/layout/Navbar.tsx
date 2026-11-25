'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import {
  LogOut,
  Users,
  LayoutDashboard,
  Settings,
  Menu,
  X,
} from 'lucide-react';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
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

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  match: (pathname: string) => boolean;
}

export function Navbar({ user, unreadCount = 0 }: NavbarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [openForPath, setOpenForPath] = useState<string | null>(null);
  // Instant optimistic active target so the top-lamp spotlight glides on click (0ms latency)
  // without waiting for the server response; automatically hands off once pathname changes.
  const [navIntent, setNavIntent] = useState<{ from: string; to: string } | null>(null);

  const mobileOpen = openForPath === pathname;
  const isNavigating = Boolean(
    navIntent && navIntent.from === pathname && navIntent.to !== pathname
  );
  const effectivePath = isNavigating && navIntent ? navIntent.to : pathname;

  // Pre-warm primary portal routes for instant tab switching
  useEffect(() => {
    if (!user) return;
    router.prefetch('/dashboard');
    router.prefetch('/settings');
    if (user.is_owner) {
      router.prefetch('/admin/users');
    }
  }, [router, user]);

  // Lock body scroll when mobile fullscreen drawer is open
  useEffect(() => {
    if (!mobileOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenForPath(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileOpen]);

  // Don't show navbar on auth pages
  const authPages = ['/login', '/set-password', '/reset-password'];
  if (authPages.some((p) => pathname.startsWith(p))) {
    return null;
  }

  const navItems: NavItem[] = user
    ? [
        {
          href: '/dashboard',
          label: 'Dashboard',
          icon: LayoutDashboard,
          match: (p) => p === '/dashboard' || p.startsWith('/projects/'),
        },
        ...(user.is_owner
          ? [
              {
                href: '/admin/users',
                label: 'Users',
                icon: Users,
                match: (p: string) => p.startsWith('/admin/users'),
              },
            ]
          : []),
        {
          href: '/settings',
          label: 'Settings',
          icon: Settings,
          match: (p) => p.startsWith('/settings'),
        },
      ]
    : [];

  const handleNavClick = (href: string) => {
    if (pathname !== href) {
      setNavIntent({ from: pathname, to: href });
    }
    setOpenForPath(null);
  };

  return (
    <>
      <header className="sticky top-0 z-40 h-16 border-b border-hairline bg-paper/85 backdrop-blur-md">
        {user && <ProfileChangesListener />}

        <div className="mx-auto h-full max-w-7xl px-4 sm:px-6 xl:px-10">
          <div className="flex h-full items-center justify-between gap-4">
            {/* Upper-left: Brand mark + Portal label */}
            <Link
              href="/dashboard"
              prefetch={true}
              onClick={() => handleNavClick('/dashboard')}
              className="group flex items-center gap-2.5 min-w-0 py-1 cursor-pointer"
            >
              <span className="font-display text-[15px] sm:text-base font-semibold tracking-tight text-ink group-hover:text-signal transition-colors inline-flex items-center gap-1.5 min-w-0">
                <span className="truncate max-w-[170px] sm:max-w-[260px]">
                  {user?.display_name?.trim() || 'Collaborator'}
                </span>
                <span
                  aria-hidden="true"
                  className="inline-block w-[6px] h-[6px] bg-signal shrink-0 translate-y-[1px]"
                />
              </span>
              <span
                aria-hidden="true"
                className="hidden sm:inline-block h-3.5 w-px bg-hairline shrink-0"
              />
              <span className="hidden sm:inline-block font-display text-xs font-medium text-slate truncate">
                Collaborator Portal
              </span>
            </Link>

            {/* Upper-right: Desktop nav with gliding top-lamp spotlight + utilities */}
            <div className="flex items-center gap-1.5 sm:gap-2 h-full">
              {user && (
                <nav
                  aria-label="Primary navigation"
                  className="hidden lg:flex items-stretch h-full mr-2"
                >
                  {navItems.map((item) => {
                    const active = item.match(effectivePath);
                    const Icon = item.icon;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        prefetch={true}
                        onClick={() => handleNavClick(item.href)}
                        aria-current={active ? 'page' : undefined}
                        className={`relative flex items-center gap-2 px-4 h-full font-display text-sm font-medium transition-colors cursor-pointer ${
                          active ? 'text-signal' : 'text-slate hover:text-ink'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="nav-spotlight"
                            transition={{
                              type: 'spring',
                              stiffness: 380,
                              damping: 32,
                            }}
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0"
                          >
                            {/* Top-edge 2.5px signal lamp bar + bloom */}
                            <span className="nav-lamp-bar absolute top-0 left-1 right-1 h-[2.5px]" />
                            {/* Downward trapezoidal spotlight cone */}
                            <span className="nav-spotlight-cone absolute top-[2.5px] inset-x-0 bottom-0" />
                          </motion.span>
                        )}
                        <Icon size={15} className="relative z-10 shrink-0" />
                        <span className="relative z-10">{item.label}</span>
                      </Link>
                    );
                  })}
                </nav>
              )}

              {user && (
                <NotificationBell
                  currentUser={user}
                  initialUnreadCount={unreadCount}
                />
              )}

              <ThemeToggle />

              {/* Desktop user identity + sign-out */}
              {user && (
                <div className="hidden lg:flex items-center gap-2 ml-1.5 pl-3 border-l border-hairline">
                  <Link
                    href="/settings"
                    prefetch={true}
                    onClick={() => handleNavClick('/settings')}
                    className={`flex items-center gap-2.5 rounded-[2px] px-2 py-1 border transition-all cursor-pointer ${
                      effectivePath.startsWith('/settings')
                        ? 'border-signal/50 bg-glow-surface'
                        : 'border-transparent hover:border-hairline hover:bg-glow-surface'
                    }`}
                    title="Profile settings"
                    aria-label="Profile settings"
                  >
                    <div className="text-right">
                      <p className="font-display text-xs font-semibold text-ink leading-tight">
                        {user.display_name}
                      </p>
                      <p className="font-display text-[11px] text-slate leading-tight">
                        {user.is_owner ? 'Principal' : 'Collaborator'}
                      </p>
                    </div>
                    <Avatar
                      name={user.display_name}
                      src={user.avatar_url}
                      size="md"
                      title="Profile settings"
                    />
                  </Link>

                  <form action="/auth/signout" method="POST">
                    <button
                      type="submit"
                      className="btn btn-icon btn-ghost text-slate hover:text-status-danger"
                      aria-label="Sign out"
                      title="Sign out"
                    >
                      <LogOut size={16} />
                    </button>
                  </form>
                </div>
              )}

              {/* Mobile / Tablet (<lg) drawer trigger */}
              {user && (
                <div className="lg:hidden">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenForPath((p) => (p === pathname ? null : pathname))
                    }
                    aria-expanded={mobileOpen}
                    aria-controls="mobile-nav-drawer"
                    aria-label={
                      mobileOpen ? 'Close navigation menu' : 'Open navigation menu'
                    }
                    className="btn btn-icon btn-ghost text-ink min-h-[42px] min-w-[42px]"
                  >
                    {mobileOpen ? <X size={20} /> : <Menu size={20} />}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Hairline navigation progress indicator while transitioning between routes */}
        <AnimatePresence>
          {isNavigating && (
            <motion.div
              aria-hidden="true"
              initial={{ scaleX: 0, opacity: 0.9 }}
              animate={{ scaleX: 0.85, opacity: 1 }}
              exit={{ scaleX: 1, opacity: 0 }}
              transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-signal origin-left"
            />
          )}
        </AnimatePresence>
      </header>

      {/* Fullscreen responsive navigation drawer for <lg */}
      <AnimatePresence>
        {mobileOpen && user && (
          <motion.div
            id="mobile-nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="lg:hidden fixed inset-0 top-16 z-50 bg-paper/98 backdrop-blur-md border-t border-hairline flex flex-col justify-between overflow-y-auto px-5 py-6"
          >
            <div className="space-y-6">
              {/* Identity block */}
              <div className="flex items-center gap-3 p-4 rounded-[2px] border border-hairline bg-surface">
                <Avatar
                  name={user.display_name}
                  src={user.avatar_url}
                  size="lg"
                />
                <div className="min-w-0">
                  <p className="font-display text-sm font-semibold text-ink truncate">
                    {user.display_name}
                  </p>
                  <p className="font-display text-xs text-slate truncate">
                    {user.email}
                  </p>
                  <span className="mt-1 inline-flex items-center gap-1.5 font-display text-[11px] text-signal">
                    <span className="w-1.5 h-1.5 bg-signal inline-block" />
                    {user.is_owner
                      ? 'Principal researcher'
                      : 'Research collaborator'}
                  </span>
                </div>
              </div>

              {/* Navigation list */}
              <nav aria-label="Mobile navigation" className="space-y-1.5">
                {navItems.map((item) => {
                  const active = item.match(effectivePath);
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      prefetch={true}
                      onClick={() => handleNavClick(item.href)}
                      className={`flex items-center justify-between min-h-[46px] px-4 rounded-[2px] border font-display text-sm font-medium transition-all cursor-pointer ${
                        active
                          ? 'border-signal bg-glow-surface text-signal'
                          : 'border-hairline bg-surface text-ink hover:border-signal/60'
                      }`}
                    >
                      <span className="flex items-center gap-3">
                        <Icon size={17} />
                        <span>{item.label}</span>
                      </span>
                      {active && (
                        <span
                          className="w-1.5 h-1.5 bg-signal"
                          aria-hidden="true"
                        />
                      )}
                    </Link>
                  );
                })}
              </nav>
            </div>

            {/* Footer sign-out */}
            <div className="pt-6 mt-6 border-t border-hairline">
              <form action="/auth/signout" method="POST">
                <button
                  type="submit"
                  className="btn btn-danger w-full min-h-[44px]"
                >
                  <LogOut size={16} />
                  <span>Sign out</span>
                </button>
              </form>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
