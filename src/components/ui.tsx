import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import {
  isSyncedRecently,
  parseSyncTimestampMs,
  SYNC_NEW_BADGE_MAX_AGE_MS,
} from '../lib/sync';

export function Card({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-[#E2E8F0] bg-white shadow-xs ${className}`}>
      {children}
    </section>
  );
}

export function SectionHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E2E8F0] pb-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[#0F172A]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-[#475569]">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function StatusBadge({
  tone,
  children,
  icon,
}: {
  tone: 'teal' | 'danger' | 'warning' | 'success' | 'neutral';
  children: ReactNode;
  icon?: ReactNode;
}) {
  const styles: Record<typeof tone, string> = {
    teal: 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E]',
    danger: 'border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]',
    warning: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]',
    success: 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]',
    neutral: 'border-[#CBD5E1] bg-[#F8FAFC] text-[#334155]',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[tone]}`}
    >
      {icon && <span aria-hidden="true">{icon}</span>}
      <span>{children}</span>
    </span>
  );
}

export function SyncedNewBadge({ syncedAt }: { syncedAt?: string | null }) {
  const [visible, setVisible] = useState(() => isSyncedRecently(syncedAt));

  useEffect(() => {
    const active = isSyncedRecently(syncedAt);
    setVisible(active);
    if (!active) return;

    const syncedMs = parseSyncTimestampMs(syncedAt);
    if (syncedMs === null) return;

    const refresh = () => {
      if (!isSyncedRecently(syncedAt)) {
        setVisible(false);
      }
    };

    const remainingMs = Math.max(0, syncedMs + SYNC_NEW_BADGE_MAX_AGE_MS - Date.now());
    const timer = setTimeout(refresh, Math.min(remainingMs + 100, 2_147_483_647));
    const periodic = setInterval(refresh, 60_000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', refresh);
    }

    return () => {
      clearTimeout(timer);
      clearInterval(periodic);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', refresh);
      }
    };
  }, [syncedAt]);

  if (!visible) return null;

  return (
    <span
      title="Data baru diterima melalui sinkronisasi Wi-Fi"
      className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:border-emerald-700/60 dark:bg-emerald-950/60 dark:text-emerald-300"
    >
      Baru
    </span>
  );
}

export function Modal({
  open,
  onClose,
  title,
  maxWidthClass = 'max-w-2xl',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  maxWidthClass?: string;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      aria-labelledby="modal-title"
      className={`m-auto w-[calc(100%-2rem)] ${maxWidthClass} rounded-2xl border border-[#E2E8F0] bg-white p-0 text-[#0F172A] shadow-2xl backdrop:bg-slate-900/50`}
    >
      <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-4">
        <h2 id="modal-title" className="text-base font-semibold text-[#0F172A]">
          {title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Tutup dialog"
          className="rounded-lg p-1.5 text-[#475569] transition hover:bg-slate-100 hover:text-[#0F172A] focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="max-h-[80vh] overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  );
}

export interface ToastNotice {
  id: number;
  tone: 'success' | 'error' | 'info';
  text: string;
}

export function ToastRegion({
  notice,
  onDismiss,
}: {
  notice: ToastNotice | null;
  onDismiss: () => void;
}) {
  if (!notice) return null;
  const styles =
    notice.tone === 'error'
      ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
      : notice.tone === 'success'
        ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
        : 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E]';

  const Icon =
    notice.tone === 'error' ? AlertTriangle : notice.tone === 'success' ? CheckCircle2 : Info;

  return (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      aria-live={notice.tone === 'error' ? 'assertive' : 'polite'}
      className={`fixed right-5 bottom-5 z-50 flex max-w-md items-center gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${styles}`}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="flex-1">{notice.text}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Tutup notifikasi"
        className="rounded p-1 hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-6 py-10 text-center">
      <div className="mb-3 rounded-full bg-white p-3 text-[#0F766E] shadow-xs" aria-hidden="true">
        {icon}
      </div>
      <p className="text-sm font-semibold text-[#0F172A]">{title}</p>
      <p className="mt-1 max-w-md text-xs leading-relaxed text-[#475569]">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export const btnPrimary =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-[#0F766E] px-3.5 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-[#0D5D57] focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:ring-offset-2 focus-visible:outline-none disabled:opacity-50';
export const btnSecondary =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm font-medium text-[#0F172A] transition hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:ring-offset-2 focus-visible:outline-none disabled:opacity-50';
export const btnDanger =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2 text-sm font-medium text-[#B91C1C] transition hover:bg-[#FEE2E2] focus-visible:ring-2 focus-visible:ring-[#DC2626] focus-visible:ring-offset-2 focus-visible:outline-none disabled:opacity-50';
export const inputCls =
  'w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#0F172A] placeholder:text-slate-400 focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20 focus:outline-none';
export const labelCls = 'mb-1.5 block text-xs font-semibold text-[#334155]';
