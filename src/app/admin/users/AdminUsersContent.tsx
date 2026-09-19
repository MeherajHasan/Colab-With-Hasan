'use client';

import { useState, useEffect } from 'react';
import { UserPlus, Shield, ShieldOff, KeyRound, Loader2, Trash2, Copy, Check, X } from 'lucide-react';
import { CollaboratorBadge, ConfirmDialog } from '@/components/ui';
import { AddUserModal } from '@/components/modals/AddUserModal';
import { deactivateUser, reactivateUser, forcePasswordReset, deleteUser } from '@/app/actions/auth';
import { useRouter } from 'next/navigation';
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
  const router = useRouter();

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
    } else {
      router.refresh();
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
    } else {
      router.refresh();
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
    router.refresh();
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

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">User Management</h1>
          <p className="text-sm text-text-secondary mt-1">
            {userList.length} user{userList.length !== 1 ? 's' : ''} total
          </p>
        </div>
        <button
          className="btn btn-primary"
          onClick={() => setShowAddUser(true)}
        >
          <UserPlus size={16} />
          Add User
        </button>
      </div>

      {actionError && (
        <div className="mb-4 rounded-[var(--radius)] bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger flex items-center justify-between">
          <span>{actionError}</span>
          <button
            onClick={() => setActionError(null)}
            className="text-xs font-semibold text-danger hover:underline ml-2"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left py-3 px-4 text-text-muted font-medium">User</th>
                <th className="text-left py-3 px-4 text-text-muted font-medium">Email</th>
                <th className="text-left py-3 px-4 text-text-muted font-medium">Status</th>
                <th className="text-left py-3 px-4 text-text-muted font-medium">Projects</th>
                <th className="text-right py-3 px-4 text-text-muted font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {userList.map((user) => (
                <tr
                  key={user.id}
                  className="border-b border-border/50 hover:bg-bg-elevated/50 transition-colors"
                >
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2">
                      <CollaboratorBadge name={user.display_name} size="sm" />
                      <div>
                        <span className="text-text-primary font-medium">
                          {user.display_name}
                        </span>
                        {user.is_owner && (
                          <span className="ml-1.5 badge badge-venue text-[10px]">
                            Owner
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-text-secondary">{user.email}</td>
                  <td className="py-3 px-4">
                    <span
                      className={`badge ${user.is_active ? 'badge-accepted' : 'badge-rejected'}`}
                    >
                      {user.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-text-secondary">
                    {user.projects.length > 0
                      ? user.projects.join(', ')
                      : '—'}
                  </td>
                  <td className="py-3 px-4">
                    {!user.is_owner && (
                      <div className="flex items-center justify-end gap-1">
                        {/* Force password reset */}
                        <button
                          className="btn btn-ghost btn-sm text-text-muted"
                          onClick={() => handleForceReset(user.id)}
                          disabled={resettingPassword === user.id}
                          title="Force password reset"
                        >
                          {resettingPassword === user.id ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : resetSent === user.id ? (
                            <span className="text-success text-xs">✓ Sent</span>
                          ) : (
                            <KeyRound size={14} />
                          )}
                        </button>

                        {/* Deactivate/Reactivate */}
                        {user.is_active ? (
                          <button
                            className="btn btn-ghost btn-sm text-text-muted hover:text-danger"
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
                            className="btn btn-ghost btn-sm text-text-muted hover:text-success"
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

                        {/* Delete user permanently */}
                        <button
                          className="btn btn-ghost btn-sm text-text-muted hover:text-danger"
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
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setResetOtpInfo(null)}
          />
          <div className="relative w-full max-w-md bg-bg-secondary border border-border rounded-[var(--radius-lg)] p-6 shadow-xl space-y-4 text-center">
            <button
              className="absolute top-4 right-4 btn btn-icon btn-ghost"
              onClick={() => setResetOtpInfo(null)}
              aria-label="Close"
            >
              <X size={16} />
            </button>
            <div className="w-12 h-12 rounded-full bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto">
              <KeyRound size={24} />
            </div>
            <div>
              <h3 className="text-base font-semibold text-text-primary">
                Password Reset Code Generated
              </h3>
              <p className="text-xs text-text-secondary mt-1">
                Dispatched email to <span className="text-text-primary font-medium">{resetOtpInfo.email}</span>.
              </p>
            </div>
            <div className="bg-bg-tertiary border border-border rounded-lg p-4 text-left">
              <span className="text-xs text-text-muted block mb-1">
                One-Time Reset Code (Valid for 10 min):
              </span>
              <div className="flex items-center justify-between">
                <span className="text-2xl font-mono font-bold tracking-widest text-accent select-all">
                  {resetOtpInfo.otp}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm flex items-center gap-1.5"
                  onClick={() => {
                    navigator.clipboard.writeText(resetOtpInfo.otp);
                    setCopiedResetOtp(true);
                    setTimeout(() => setCopiedResetOtp(false), 2000);
                  }}
                >
                  {copiedResetOtp ? <Check size={14} className="text-success" /> : <Copy size={14} />}
                  {copiedResetOtp ? 'Copied!' : 'Copy Code'}
                </button>
              </div>
              <p className="text-[11px] text-text-muted mt-2">
                Share this code directly with the user so they can reset their password on the reset page.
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
    </div>
  );
}
