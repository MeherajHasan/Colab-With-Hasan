'use client';

import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, X } from 'lucide-react';
import { ReactNode, useCallback, useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

const emptySubscribe = () => () => {};

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'default';
  loading?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'default',
  loading = false,
}: ConfirmDialogProps) {
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) onClose();
    },
    [onClose, loading]
  );

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.addEventListener('keydown', handleKeyDown);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, handleKeyDown]);

  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const confirmBtnClass =
    variant === 'danger'
      ? 'btn btn-danger'
      : variant === 'warning'
        ? 'btn bg-status-pending-bg text-status-pending border-status-pending/40 hover:border-status-pending'
        : 'btn btn-primary';

  if (!isClient) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <motion.div
            className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => {
              if (!loading) onClose();
            }}
          />

          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            className="relative w-full max-w-md bg-surface border border-hairline rounded-[2px] p-6 shadow-[0_18px_48px_-12px_rgba(0,0,0,0.55)]"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16 }}
          >
            <button
              type="button"
              className="absolute! top-3.5 right-3.5 btn btn-icon btn-ghost"
              onClick={onClose}
              disabled={loading}
              aria-label="Close dialog"
            >
              <X size={16} />
            </button>

            {variant !== 'default' && (
              <div
                className={`mb-4 w-9 h-9 rounded-[2px] border flex items-center justify-center ${
                  variant === 'danger'
                    ? 'bg-status-danger-bg text-status-danger border-status-danger/30'
                    : 'bg-status-pending-bg text-status-pending border-status-pending/30'
                }`}
              >
                <AlertTriangle size={18} />
              </div>
            )}

            <h3
              id="confirm-dialog-title"
              className="font-display text-lg font-semibold text-ink pr-8 mb-1.5"
            >
              {title}
            </h3>

            {description && (
              <p className="font-serif text-sm text-slate leading-relaxed mb-4">
                {description}
              </p>
            )}

            {children && <div className="mb-4">{children}</div>}

            <div className="flex items-center justify-end gap-2.5 mt-6 pt-4 border-t border-hairline">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onClose}
                disabled={loading}
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                className={confirmBtnClass}
                onClick={onConfirm}
                disabled={loading}
              >
                {loading ? 'Please wait…' : confirmLabel}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}
