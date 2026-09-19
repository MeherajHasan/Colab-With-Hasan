'use client';

import { useState, useEffect } from 'react';
import { UserPlus, Shield, ShieldOff, KeyRound, Loader2, Trash2 } from 'lucide-react';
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
  const [showDeactivateConfirm, setShowDeactivateConfirm] = useState<UserWithProjects | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<UserWithProjects | null>(null);
  const [resetSent, setResetSent] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    setUserList(users);
  }, [users]);

  async function handleDeactivate(user: UserWithProjects) {
    setDeactivating(user.id);
    setActionError(null);
    const res = await deactivateUser(user.id);
    if (res?.error) {
      setActionError(res.error);
      setDeactivating(null);
      return;
    }
    setUserList((prev) =>
      prev.map((u) => (u.id === user.id ? { ...u, is_active: false } : u))
    );
    setDeactivating(null);
    setShowDeactivateConfirm(null);
    router.refresh();
  }

  async function handleDeleteUser(user: UserWithProjects) {
    setDeleting(user.id);
    setActionError(null);
    const res = await deleteUser(user.id);
    if (res?.error) {
      setActionError(res.error);
      setDeleting(null);
      return;
    }
    setUserList((prev) => prev.filter((u) => u.id !== user.id));
    setDeleting(null);
    setShowDeleteConfirm(null);
    router.refresh();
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
    await forcePasswordReset(userId);
    setResettingPassword(null);
    setResetSent(userId);
    setTimeout(() => setResetSent(null), 5000);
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
    </div>
  );
}
