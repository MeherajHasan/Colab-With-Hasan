'use client';

import { useState, useEffect } from 'react';
import { UserPlus, Shield, ShieldOff, KeyRound, Loader2, Trash2, Copy, Check, X } from 'lucide-react';
import { CollaboratorBadge, ConfirmDialog, PageHeader } from '@/components/ui';
import { PageTransition } from '@/components/layout/PageTransition';
import { AddUserModal } from '@/components/modals/AddUserModal';
import { deactivateUser, reactivateUser, forcePasswordReset, deleteUser } from '@/app/actions/auth';
import type { Profile } from '@/lib/types';

interface UserWithProjects extends Profile {
  projects: string[];
}

interface AdminUsersContentProps {
  users: UserWithProjects[];
  currentUser: Profile;
}

export function AdminUsersContent({ users, currentUser }: AdminUsersContentProps) {
  const [userList, setUserList] = useState<UserWithProjects[]>(users);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showAddUser, setShowAddUser] = useState(false);
  const [deactivating, setDeactivating] = useState<string | null>(null);
  const [reactivating, setReactivating] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [resettingPassword, setResettingPassword] = useState<string | null>(null);
  const [resetSent, setResetSent] = useState<string | null>(null);
  const [resetOtpInfo, setResetOtpInfo] = useState<{ email: string; otp: string } | null>(null);
  const [copiedResetOtp, setCopiedResetOtp] = useState(false);
  const [showDeactivateConfirm, setShowDeactivateConfirm] = useState<UserWithProjects | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<UserWithProjects | null>(null);

  useEffect(() => {
    setUserList(users);
  }, [users]);

  async function handleDeactivate(user: UserWithProjects) {
    setDeactivating(user.id);
    setActionError(null);
    setShowDeactivateConfirm(null);

    // Optimistically mark inactive immediately
    setUserList((prev) =>
      prev.map((u) => (u.id === user.id ? { ...u, is_active: false } : u))
    );

    const res = await deactivateUser(user.id);
    setDeactivating(null);

    if (res?.error) {
      // Rollback on error
      setUserList((prev) =>
        prev.map((u) => (u.id === user.id ? { ...u, is_active: true } : u))
      );
      setActionError(res.error);
    }
  }

  async function handleDeleteUser(user: UserWithProjects) {
    setDeleting(user.id);
    setActionError(null);
    setShowDeleteConfirm(null);

    // Optimistically remove user from table immediately
    setUserList((prev) => prev.filter((u) => u.id !== user.id));

    const res = await deleteUser(user.id);
    setDeleting(null);

    if (res?.error) {
      // Rollback on error
      setUserList((prev) => [...prev, user]);
      setActionError(res.error);
    }
  }

  async function handleReactivate(userId: string) {
    setReactivating(userId);
    setActionError(null);
    const res = await reactivateUser(userId);
    if (res?.error) {
      setActionError(res.error);
      setReactivating(null);
      return;
    }
    setUserList((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, is_active: true } : u))
    );
    setReactivating(null);
  }

  async function handleForceReset(userId: string) {
    setResettingPassword(userId);
    const targetUser = userList.find((u) => u.id === userId);
    const res = await forcePasswordReset(userId);
    setResettingPassword(null);
    if (res && 'otp' in res && res.otp && targetUser) {
      setResetOtpInfo({ email: targetUser.email, otp: res.otp });
    } else {
      setResetSent(userId);
      setTimeout(() => setResetSent(null), 5000);
    }
  }

  const activeUsers = userList.filter((u) => u.is_active).length;
  const inactiveUsers = userList.length - activeUsers;
  const ownersCount = userList.filter((u) => u.is_owner).length;

  return (
    <PageTransition className="mx-auto max-w-6xl px-4 sm:px-6 xl:px-10 py-8 sm:py-10">
      <PageHeader
        sectionLabel="Access control"
        title="User Management"
        description="Invite research collaborators, rotate one-time reset codes, or revoke workspace access."
        stats={[
          { label: 'Total accounts', value: userList.length, accent: 'default' },
          { label: 'Active collaborators', value: activeUsers, accent: 'published' },
          { label: 'Deactivated', value: inactiveUsers, accent: inactiveUsers > 0 ? 'pending' : 'default' },
          { label: 'Principal admin', value: ownersCount, accent: 'signal' },
        ]}
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowAddUser(true)}
          >
            <UserPlus size={16} />
            <span>Add user</span>
          </button>
        }
      />

      {actionError && (
        <div
          role="alert"
          className="mb-5 rounded-[2px] bg-status-danger-bg border border-status-danger/30 px-4 py-3 font-display text-sm text-status-danger flex items-center justify-between"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-xs font-semibold text-status-danger hover:underline ml-3"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="rounded-[2px] border border-hairline bg-surface overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-hairline bg-paper/60">
                <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                  Researcher
                </th>
                <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                  Email
                </th>
                <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                  Status
                </th>
                <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                  Projects
                </th>
                <th className="text-right py-3 px-4 font-display text-xs font-medium text-slate">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {userList.map((user) => (
                <tr
                  key={user.id}
                  className="hover:bg-glow-surface transition-colors"
                >
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2.5">
                      <CollaboratorBadge
                        name={user.display_name}
                        src={user.avatar_url}
                        size="sm"
                      />
                      <div className="flex items-center gap-1.5">
                        <span className="font-display text-ink font-medium">
                          {user.display_name}
                        </span>
                        {user.is_owner && (
                          <span className="badge badge-venue text-[10px]">
                            Principal
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 font-display text-xs sm:text-sm text-slate">
                    {user.email}
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`badge ${
                        user.is_active ? 'badge-accepted' : 'badge-rejected'
                      }`}
                    >
                      {user.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-3 px-4 font-serif text-sm text-slate">
                    {user.projects.length > 0
                      ? user.projects.join(', ')
                      : '—'}
                  </td>
                  <td className="py-3 px-4">
                    {!user.is_owner && (
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm text-slate hover:text-signal"
                          onClick={() => handleForceReset(user.id)}
                          disabled={resettingPassword === user.id}
                          title="Force password reset"
                        >
                          {resettingPassword === user.id ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : resetSent === user.id ? (
                            <span className="text-status-published text-xs">Sent</span>
                          ) : (
                            <KeyRound size={14} />
                          )}
                        </button>

                        {user.is_active ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm text-slate hover:text-status-danger"
                            onClick={() => setShowDeactivateConfirm(user)}
                            disabled={deactivating === user.id}
                            title="Deactivate user"
                          >
                            {deactivating === user.id ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <ShieldOff size={14} />
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm text-slate hover:text-status-published"
                            onClick={() => handleReactivate(user.id)}
                            disabled={reactivating === user.id}
                            title="Reactivate user"
                          >
                            {reactivating === user.id ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <Shield size={14} />
                            )}
                          </button>
                        )}

                        <button
                          type="button"
                          className="btn btn-ghost btn-sm text-slate hover:text-status-danger"
                          onClick={() => setShowDeleteConfirm(user)}
                          disabled={deleting === user.id}
                          title="Delete user permanently"
                        >
                          {deleting === user.id ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : (
                            <Trash2 size={14} />
                          )}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add User Modal */}
      {showAddUser && <AddUserModal onClose={() => setShowAddUser(false)} />}

      {/* Deactivate Confirm Dialog */}
      <ConfirmDialog
        open={!!showDeactivateConfirm}
        onClose={() => setShowDeactivateConfirm(null)}
        onConfirm={() =>
          showDeactivateConfirm && handleDeactivate(showDeactivateConfirm)
        }
        title={`Deactivate ${showDeactivateConfirm?.display_name}?`}
        description="This will immediately block their login. They won't be able to access any projects or tasks. You can reactivate them later."
        confirmLabel="Deactivate"
        variant="danger"
        loading={deactivating !== null}
      />

      {/* Delete User Confirm Dialog */}
      <ConfirmDialog
        open={!!showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(null)}
        onConfirm={() =>
          showDeleteConfirm && handleDeleteUser(showDeleteConfirm)
        }
        title={`Delete ${showDeleteConfirm?.display_name} permanently?`}
        description="This will permanently delete this user from the system. If you want to collaborate with them in the future, you will need to invite them again like a new user."
        confirmLabel={deleting !== null ? 'Deleting…' : 'Delete permanently'}
        variant="danger"
        loading={deleting !== null}
      />

      {/* Forced Password Reset OTP Modal */}
      {resetOtpInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
            onClick={() => setResetOtpInfo(null)}
          />
          <div className="relative w-full max-w-md bg-surface border border-hairline rounded-[2px] p-6 shadow-2xl space-y-4 text-center">
            <button
              type="button"
              className="absolute! top-3.5 right-3.5 btn btn-icon btn-ghost"
              onClick={() => setResetOtpInfo(null)}
              aria-label="Close"
            >
              <X size={16} />
            </button>
            <div className="w-11 h-11 rounded-[2px] border border-status-pending/30 bg-status-pending-bg text-status-pending flex items-center justify-center mx-auto">
              <KeyRound size={20} />
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-ink">
                Password reset code generated
              </h3>
              <p className="font-serif text-xs text-slate mt-1">
                Email dispatched to{' '}
                <span className="font-display text-ink font-medium">
                  {resetOtpInfo.email}
                </span>
                .
              </p>
            </div>
            <div className="bg-paper border border-hairline rounded-[2px] p-4 text-left">
              <span className="font-display text-xs text-slate block mb-1.5">
                One-time reset code (valid for 10 min)
              </span>
              <div className="flex items-center justify-between gap-2">
                <span className="text-2xl font-display tabular-nums font-semibold tracking-widest text-signal select-all">
                  {resetOtpInfo.otp}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    navigator.clipboard.writeText(resetOtpInfo.otp);
                    setCopiedResetOtp(true);
                    setTimeout(() => setCopiedResetOtp(false), 2000);
                  }}
                >
                  {copiedResetOtp ? (
                    <Check size={14} className="text-status-published" />
                  ) : (
                    <Copy size={14} />
                  )}
                  <span>{copiedResetOtp ? 'Copied' : 'Copy code'}</span>
                </button>
              </div>
              <p className="font-serif text-xs text-slate mt-2.5">
                Share this code directly with the researcher so they can reset their password on the reset page.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary w-full"
              onClick={() => setResetOtpInfo(null)}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </PageTransition>
  );
}
