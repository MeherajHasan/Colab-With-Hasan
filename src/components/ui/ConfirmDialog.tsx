'use client';

import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, X } from 'lucide-react';
import { ReactNode, useCallback, useEffect } from 'react';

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
  // Close on Escape
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    },
    [onClose]
  );

  useEffect(() => {
    if (open) {
      document.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [open, handleKeyDown]);

  const confirmBtnClass =
    variant === 'danger'
      ? 'btn btn-danger'
      : variant === 'warning'
        ? 'btn bg-warning/15 text-warning border-warning/25 hover:bg-warning/25'
        : 'btn btn-primary';

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <motion.div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={onClose}
          />

          {/* Dialog */}
          <motion.div
            className="relative w-full max-w-md bg-bg-secondary border border-border rounded-[var(--radius-lg)] p-6 shadow-xl"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.15 }}
          >
            {/* Close button */}
            <button
              className="absolute top-4 right-4 btn btn-icon btn-ghost"
              onClick={onClose}
              aria-label="Close dialog"
            >
              <X size={16} />
            </button>

            {/* Icon for danger/warning */}
            {variant !== 'default' && (
              <div
                className={`mb-4 w-10 h-10 rounded-full flex items-center justify-center ${
                  variant === 'danger'
                    ? 'bg-danger/15 text-danger'
                    : 'bg-warning/15 text-warning'
                }`}
              >
                <AlertTriangle size={20} />
              </div>
            )}

            <h3 className="text-lg font-semibold text-text-primary mb-1">
              {title}
            </h3>

            {description && (
              <p className="text-sm text-text-secondary mb-4">{description}</p>
            )}

            {children && <div className="mb-4">{children}</div>}

            <div className="flex items-center justify-end gap-3 mt-6">
              <button
                className="btn btn-secondary"
                onClick={onClose}
                disabled={loading}
              >
                {cancelLabel}
              </button>
              <button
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
    </AnimatePresence>
  );
}
