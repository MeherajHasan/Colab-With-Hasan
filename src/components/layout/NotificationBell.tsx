'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Bell,
  MessageSquare,
  CheckCircle2,
  AlertCircle,
  ClipboardList,
  UserCheck,
  CheckCheck,
  Loader2,
  FolderPlus,
  FolderEdit,
  FileEdit,
  Video,
  CalendarClock,
} from 'lucide-react';
import {
  getNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from '@/app/actions/notifications';
import { createClient } from '@/lib/supabase/client';
import type { Notification } from '@/lib/types';

interface NotificationBellProps {
  currentUser?: {
    id?: string;
    display_name: string;
    email: string;
    is_owner: boolean;
  } | null;
  initialUnreadCount?: number;
}

export function NotificationBell({
  currentUser,
  initialUnreadCount = 0,
}: NotificationBellProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(initialUnreadCount);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Sync initial unread count
  useEffect(() => {
    setUnreadCount(initialUnreadCount);
  }, [initialUnreadCount]);

  // Real-time notification updates
  useEffect(() => {
    if (!currentUser?.id) return;

    const supabase = createClient();
    const channel = supabase
      .channel(`notifications-user-${currentUser.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
        },
        (payload) => {
          const row = payload.new as Partial<Notification> | null;
          if (!row || row.user_id !== currentUser.id) return;
          if (payload.eventType === 'INSERT') {
            const newNotif = payload.new as Notification;
            setNotifications((prev) => [
              newNotif,
              ...prev.filter((n) => n.id !== newNotif.id),
            ]);
            setUnreadCount((c) => c + 1);
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as Notification;
            setNotifications((prev) =>
              prev.map((n) => (n.id === updated.id ? updated : n))
            );
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUser?.id]);

  // Click outside listener to close dropdown
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // Fetch notifications
  const loadNotifications = async () => {
    setLoading(true);
    const res = await getNotifications(25);
    if (res.notifications) {
      setNotifications(res.notifications);
    }
    setLoading(false);
  };

  // Toggle dropdown and clear badge
  const handleToggle = () => {
    if (!isOpen) {
      setIsOpen(true);
      loadNotifications();

      if (unreadCount > 0) {
        setUnreadCount(0);
        markAllNotificationsAsRead();
      }
    } else {
      setIsOpen(false);
    }
  };

  const handleNotificationClick = async (notif: Notification) => {
    setIsOpen(false);

    if (!notif.read_at) {
      markNotificationAsRead(notif.id);
      setNotifications((prev) =>
        prev.map((n) =>
          n.id === notif.id ? { ...n, read_at: new Date().toISOString() } : n
        )
      );
    }

    if (notif.project_id) {
      const isMeetingNotif =
        notif.type === 'meeting_scheduled' ||
        notif.type === 'meeting_reminder' ||
        notif.type === 'meeting_updated';
      const query = isMeetingNotif
        ? '?tab=meetings'
        : notif.task_id
          ? `?taskId=${notif.task_id}`
          : '';
      router.push(`/projects/${notif.project_id}${query}`);
    }
  };

  const handleMarkAllRead = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setUnreadCount(0);
    setNotifications((prev) =>
      prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() }))
    );
    await markAllNotificationsAsRead();
  };

  const getNotificationIcon = (type: string) => {
    switch (type) {
      case 'task_completed':
        return (
          <CheckCircle2
            size={15}
            className="text-status-published shrink-0 mt-0.5"
          />
        );
      case 'task_reopened':
        return (
          <AlertCircle
            size={15}
            className="text-status-pending shrink-0 mt-0.5"
          />
        );
      case 'new_comment':
        return (
          <MessageSquare size={15} className="text-signal shrink-0 mt-0.5" />
        );
      case 'task_reassigned':
        return <UserCheck size={15} className="text-signal shrink-0 mt-0.5" />;
      case 'project_added':
        return <FolderPlus size={15} className="text-signal shrink-0 mt-0.5" />;
      case 'project_updated':
        return <FolderEdit size={15} className="text-signal shrink-0 mt-0.5" />;
      case 'task_updated':
        return <FileEdit size={15} className="text-signal shrink-0 mt-0.5" />;
      case 'meeting_scheduled':
        return <Video size={15} className="text-signal shrink-0 mt-0.5" />;
      case 'meeting_reminder':
        return <CalendarClock size={15} className="text-status-pending shrink-0 mt-0.5" />;
      case 'meeting_updated':
        return <Video size={15} className="text-signal shrink-0 mt-0.5" />;
      case 'task_assigned':
      default:
        return (
          <ClipboardList size={15} className="text-signal shrink-0 mt-0.5" />
        );
    }
  };

  const formatTimeAgo = (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(dateStr).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={handleToggle}
        className={`btn btn-icon relative border ${
          isOpen
            ? 'border-signal bg-glow-surface text-signal'
            : 'border-transparent bg-transparent text-slate hover:text-ink hover:border-hairline hover:bg-glow-surface'
        }`}
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        title="Notifications"
      >
        <Bell size={17} />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] rounded-[2px] bg-signal text-white font-display tabular-nums text-[10px] font-semibold flex items-center justify-center px-1 ring-2 ring-paper">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.15 }}
            className="absolute right-0 mt-2 w-[calc(100vw-2rem)] max-w-sm sm:w-96 rounded-[2px] border border-hairline bg-surface z-50 overflow-hidden flex flex-col shadow-[0_12px_36px_-12px_rgba(0,0,0,0.45)]"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-hairline bg-paper/60">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 bg-signal inline-block" aria-hidden="true" />
                <span className="font-display text-sm font-semibold text-ink">
                  Notifications
                </span>
                {unreadCount > 0 && (
                  <span className="font-display tabular-nums text-[11px] px-1.5 py-0.5 rounded-[2px] bg-signal-dim text-signal font-medium">
                    {unreadCount} new
                  </span>
                )}
              </div>
              {notifications.some((n) => !n.read_at) && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="font-display text-xs text-slate hover:text-signal flex items-center gap-1 transition-colors cursor-pointer"
                  title="Mark all as read"
                >
                  <CheckCheck size={14} />
                  <span>Mark all read</span>
                </button>
              )}
            </div>

            {/* List Content */}
            <div className="max-h-[380px] overflow-y-auto divide-y divide-hairline">
              {loading && notifications.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-slate gap-2">
                  <Loader2 size={18} className="animate-spin text-signal" />
                  <span className="font-display text-xs">Loading notifications…</span>
                </div>
              ) : notifications.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
                  <div className="w-9 h-9 rounded-[2px] border border-hairline bg-paper flex items-center justify-center text-slate mb-2.5">
                    <Bell size={18} />
                  </div>
                  <p className="font-display text-sm font-medium text-ink">
                    No notifications yet
                  </p>
                  <p className="font-serif text-xs text-slate mt-1">
                    You&apos;ll be notified when tasks are assigned, completed, or commented on.
                  </p>
                </div>
              ) : (
                notifications.map((notif) => {
                  const isUnread = !notif.read_at;
                  return (
                    <div
                      key={notif.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleNotificationClick(notif)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleNotificationClick(notif);
                        }
                      }}
                      className={`flex items-start gap-3 p-3.5 transition-colors cursor-pointer text-left ${
                        isUnread
                          ? 'bg-signal-dim/40 hover:bg-signal-dim/70 border-l-2 border-signal'
                          : 'hover:bg-glow-surface'
                      }`}
                    >
                      {getNotificationIcon(notif.type)}

                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline justify-between gap-2">
                          <p
                            className={`font-display text-xs sm:text-[13px] leading-snug truncate ${
                              isUnread
                                ? 'font-semibold text-ink'
                                : 'font-medium text-slate'
                            }`}
                          >
                            {notif.title}
                          </p>
                          <span className="font-display tabular-nums text-[11px] text-slate shrink-0">
                            {formatTimeAgo(notif.created_at)}
                          </span>
                        </div>

                        {notif.message && (
                          <p
                            className={`font-serif text-xs mt-1 line-clamp-2 leading-relaxed ${
                              isUnread ? 'text-ink/90' : 'text-slate'
                            }`}
                          >
                            {notif.message}
                          </p>
                        )}
                      </div>

                      {isUnread && (
                        <span
                          className="w-1.5 h-1.5 bg-signal shrink-0 mt-1.5"
                          title="Unread"
                        />
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
