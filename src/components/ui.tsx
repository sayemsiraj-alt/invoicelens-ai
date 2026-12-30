import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  X,
} from 'lucide-react';
import { statusLabel } from '../lib/format';

export function StatusText({ status }: { status: string }) {
  switch (status) {
    case 'completed':
    case 'matched':
    case 'match':
    case 'approved':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#047857] whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#059669]" aria-hidden="true" />
          {status === 'matched' || status === 'match' ? 'Match' : statusLabel(status)}
        </span>
      );
    case 'needs_review':
    case 'warning':
    case 'missing_records':
    case 'missing_left':
    case 'missing_right':
    case 'only_in_pdf':
    case 'only_in_spreadsheet':
    case 'changes_requested':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B45309] whitespace-nowrap">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {status === 'only_in_pdf'
            ? 'PDF Only'
            : status === 'only_in_spreadsheet'
              ? 'Sheet Only'
              : status === 'missing_left'
                ? 'Missing Primary'
                : status === 'missing_right'
                  ? 'Missing Target'
                  : status === 'missing_records'
                    ? 'Missing Records'
                    : statusLabel(status)}
        </span>
      );
    case 'failed':
    case 'error':
    case 'mismatch':
    case 'discrepancies':
    case 'rejected':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {status === 'mismatch'
            ? 'Mismatch'
            : status === 'discrepancies'
              ? 'Discrepancies'
              : statusLabel(status)}
        </span>
      );
    case 'processing':
    case 'running':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0D9488] whitespace-nowrap">
          <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" aria-hidden="true" />
          {statusLabel(status)}
        </span>
      );
    case 'pending_approval':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {statusLabel(status)}
        </span>
      );
    case 'queued':
    case 'uploaded':
    case 'draft':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569] whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {statusLabel(status)}
        </span>
      );
    case 'both_missing':
      return <span className="text-xs text-[#64748B] whitespace-nowrap">Both Missing</span>;
    default:
      return <span className="text-xs font-medium text-[#475569] whitespace-nowrap">{statusLabel(status)}</span>;
  }
}

export function SeverityText({ severity }: { severity: 'error' | 'warning' | 'info' }) {
  if (severity === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        Error
      </span>
    );
  }
  if (severity === 'warning') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B45309] whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        Warning
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569] whitespace-nowrap">
      <Info className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      Info
    </span>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="py-12 px-6 text-center">
      <h3 className="text-sm font-semibold text-[#0F172A]">{title}</h3>
      <p className="mt-1.5 text-sm text-[#64748B] max-w-md mx-auto">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-5 px-4 py-2 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] rounded-lg transition-colors whitespace-nowrap"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function SkeletonRows({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <tbody>
      {Array.from({ length: rows }).map((_, rIdx) => (
        <tr key={rIdx} className="border-b border-[#E2E8F0]">
          {Array.from({ length: cols }).map((__, cIdx) => (
            <td key={cIdx} className="px-4 py-3">
              <div className="h-4 bg-[#E2E8F0]/70 rounded animate-pulse max-w-[160px]" />
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

export function ToastNotice({
  notice,
  onDismiss,
}: {
  notice: { kind: 'success' | 'error' | 'info'; message: string } | null;
  onDismiss: () => void;
}) {
  if (!notice) return null;
  const colorClasses =
    notice.kind === 'error'
      ? 'bg-white border-[#FCA5A5] text-[#991B1B]'
      : notice.kind === 'success'
        ? 'bg-white border-[#86EFAC] text-[#166534]'
        : 'bg-white border-[#CBD5E1] text-[#0F172A]';
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-5 right-5 z-50 flex items-center gap-3 px-4 py-3 rounded-lg border shadow-sm max-w-md ${colorClasses}`}
    >
      {notice.kind === 'error' ? (
        <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
      ) : notice.kind === 'success' ? (
        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
      ) : (
        <Info className="w-4 h-4 shrink-0" aria-hidden="true" />
      )}
      <span className="text-sm font-medium">{notice.message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="ml-auto p-1 rounded hover:bg-black/5 transition-colors"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">{title}</h1>
        <p className="mt-1 text-sm text-[#64748B]">{subtitle}</p>
      </div>
      {action && <div className="flex items-center gap-2 shrink-0">{action}</div>}
    </div>
  );
}
