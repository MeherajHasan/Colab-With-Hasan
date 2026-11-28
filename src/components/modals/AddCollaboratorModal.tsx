'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2, UserPlus } from 'lucide-react';
import { addCollaborator } from '@/app/actions/projects';
import { CollaboratorBadge } from '@/components/ui';
import type { Profile } from '@/lib/types';

interface AddCollaboratorModalProps {
  projectId: string;
  currentMembers: Profile[];
  allUsers: Profile[];
  onClose: () => void;
}

export function AddCollaboratorModal({
  projectId,
  currentMembers,
  allUsers,
  onClose,
}: AddCollaboratorModalProps) {
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentMemberIds = currentMembers.map((m) => m.id);
  const availableUsers = allUsers.filter(
    (u) => u.is_active && !currentMemberIds.includes(u.id)
  );

  async function handleAdd(userId: string) {
    setAdding(userId);
    setError(null);

    const result = await addCollaborator(projectId, userId);
    if (result.error) {
      setError(result.error);
      setAdding(null);
      return;
    }

    setAdding(null);
    onClose();
  }

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div
          className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={onClose}
        />

        <motion.div
          className="relative w-full max-w-md bg-surface border border-hairline rounded-[2px] p-6 shadow-2xl max-h-[80vh] flex flex-col"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 6 }}
          transition={{ duration: 0.16 }}
        >
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold text-ink mb-1">
                Add collaborator
              </h2>
              <p className="font-serif text-sm text-slate">
                Select an existing researcher to add to this manuscript workspace.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-icon btn-ghost shrink-0 -mt-1 -mr-1.5"
              onClick={onClose}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          {error && (
            <div className="rounded-[var(--radius)] bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger mb-4">
              {error}
            </div>
          )}

          <div className="flex-1 overflow-y-auto space-y-2">
            {availableUsers.length > 0 ? (
              availableUsers.map((user) => (
                <div
                  key={user.id}
                  className="flex items-center gap-3 p-3 rounded-[var(--radius)] bg-bg-primary hover:bg-bg-elevated transition-colors"
                >
                  <CollaboratorBadge name={user.display_name} src={user.avatar_url} size="md" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-text-primary truncate">
                      {user.display_name}
                    </p>
                    <p className="text-xs text-text-muted truncate">
                      {user.email}
                    </p>
                  </div>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => handleAdd(user.id)}
                    disabled={adding === user.id}
                  >
                    {adding === user.id ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <>
                        <UserPlus size={14} />
                        Add
                      </>
                    )}
                  </button>
                </div>
              ))
            ) : (
              <p className="text-sm text-text-muted text-center py-8">
                All active users are already members of this project.
              </p>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
