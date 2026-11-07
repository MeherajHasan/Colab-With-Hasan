'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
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
} from 'lucide-react';
import { getNotifications, markAllNotificationsAsRead, markNotificationAsRead } from '@/app/actions/notifications';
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

export function NotificationBell({ currentUser, initialUnreadCount = 0 }: NotificationBellProps) {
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
        // Unfiltered: Supabase only sends this user their own notifications (row-level
        // security), and filtered listeners proved unreliable here. The user_id check below
        // is a second safeguard.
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
            setNotifications((prev) => [newNotif, ...prev.filter((n) => n.id !== newNotif.id)]);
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
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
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

      // Clear red count badge immediately as requested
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

    // Mark single notification as read if unread
    if (!notif.read_at) {
      markNotificationAsRead(notif.id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, read_at: new Date().toISOString() } : n))
      );
    }

    // Navigate to target
    if (notif.project_id) {
      const url = `/projects/${notif.project_id}${notif.task_id ? `?taskId=${notif.task_id}` : ''}`;
      router.push(url);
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
        return <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />;
      case 'task_reopened':
        return <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />;
      case 'new_comment':
        return <MessageSquare size={16} className="text-accent flex-shrink-0 mt-0.5" />;
      case 'task_reassigned':
        return <UserCheck size={16} className="text-accent flex-shrink-0 mt-0.5" />;
      case 'project_added':
        return <FolderPlus size={16} className="text-accent flex-shrink-0 mt-0.5" />;
      case 'project_updated':
        return <FolderEdit size={16} className="text-accent flex-shrink-0 mt-0.5" />;
      case 'task_updated':
        return <FileEdit size={16} className="text-accent flex-shrink-0 mt-0.5" />;
      case 'task_assigned':
      default:
        return <ClipboardList size={16} className="text-accent flex-shrink-0 mt-0.5" />;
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
    return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  return (
    <div className="relative" ref={containerRef}>
      {/* Notification Bell Button */}
      <button
        onClick={handleToggle}
        className={`btn btn-icon btn-ghost relative ${isOpen ? 'text-accent bg-bg-elevated' : 'text-text-secondary hover:text-text-primary'}`}
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        title="Notifications"
      >
        <Bell size={18} />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] rounded-full bg-danger text-white text-[11px] font-bold flex items-center justify-center px-1 shadow-sm ring-2 ring-bg-primary animate-in zoom-in-75">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {/* Floating Dropdown List */}
      {isOpen && (
        <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-[var(--radius)] border border-border bg-bg-secondary shadow-2xl z-50 overflow-hidden flex flex-col animate-in fade-in-50 slide-in-from-top-2 duration-150">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-bg-elevated/40">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-text-primary">Notifications</span>
              {unreadCount > 0 && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-danger/20 text-danger font-medium">
                  {unreadCount} new
                </span>
              )}
            </div>
            {notifications.some((n) => !n.read_at) && (
              <button
                onClick={handleMarkAllRead}
                className="text-xs text-text-muted hover:text-accent flex items-center gap-1 transition-colors"
                title="Mark all as read"
              >
                <CheckCheck size={14} />
                <span>Mark all read</span>
              </button>
            )}
          </div>

          {/* List Content */}
          <div className="max-h-[380px] overflow-y-auto divide-y divide-border/60">
            {loading && notifications.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-text-muted gap-2">
                <Loader2 size={20} className="animate-spin text-accent" />
                <span className="text-xs">Loading notifications…</span>
              </div>
            ) : notifications.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
                <div className="w-10 h-10 rounded-full bg-bg-elevated flex items-center justify-center text-text-muted mb-2">
                  <Bell size={20} />
                </div>
                <p className="text-sm font-medium text-text-primary">No notifications yet</p>
                <p className="text-xs text-text-muted mt-1">
                  You'll be notified when tasks are assigned, completed, or commented on.
                </p>
              </div>
            ) : (
              notifications.map((notif) => {
                const isUnread = !notif.read_at;
                return (
                  <div
                    key={notif.id}
                    onClick={() => handleNotificationClick(notif)}
                    className={`flex items-start gap-3 p-3.5 transition-colors cursor-pointer text-left ${
                      isUnread
                        ? 'bg-accent/5 hover:bg-accent/10 border-l-2 border-accent'
                        : 'hover:bg-bg-elevated/60'
                    }`}
                  >
                    {getNotificationIcon(notif.type)}

                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline justify-between gap-2">
                        <p
                          className={`text-sm leading-snug truncate ${
                            isUnread ? 'font-bold text-text-primary' : 'font-medium text-text-secondary'
                          }`}
                        >
                          {notif.title}
                        </p>
                        <span className="text-[11px] text-text-muted flex-shrink-0">
                          {formatTimeAgo(notif.created_at)}
                        </span>
                      </div>

                      {notif.message && (
                        <p
                          className={`text-xs mt-1 line-clamp-2 leading-relaxed ${
                            isUnread ? 'font-medium text-text-primary' : 'text-text-muted'
                          }`}
                        >
                          {notif.message}
                        </p>
                      )}
                    </div>

                    {isUnread && (
                      <span
                        className="w-2 h-2 rounded-full bg-accent flex-shrink-0 mt-1.5"
                        title="Unread"
                      />
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
