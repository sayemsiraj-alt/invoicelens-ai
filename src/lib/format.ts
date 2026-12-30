export function formatCurrency(value: number | null | undefined, currency?: string | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const code = normalizeCurrencyCode(currency);
  if (!code || code === 'UNSPECIFIED') {
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  }
  if (code === 'BDT') {
    const absFormatted = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(value));
    return value < 0 ? `-৳${absFormatted}` : `৳${absFormatted}`;
  }
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${code} ${value.toFixed(2)}`;
  }
}

export function normalizeCurrencyCode(input?: string | null): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed === '৳') return 'BDT';
  const cleaned = trimmed.toUpperCase();
  if (cleaned === '$') return 'USD';
  if (cleaned === '€') return 'EUR';
  if (cleaned === '£') return 'GBP';
  if (cleaned === '¥') return 'JPY';
  if (/^[A-Z]{3}$/.test(cleaned)) return cleaned;
  if (cleaned.includes('USD') || cleaned.includes('US$')) return 'USD';
  if (cleaned.includes('EUR')) return 'EUR';
  if (cleaned.includes('GBP')) return 'GBP';
  if (cleaned.includes('CAD')) return 'CAD';
  if (cleaned.includes('AUD')) return 'AUD';
  if (cleaned.includes('BDT') || cleaned.includes('TAKA') || /^TK\.?$/.test(cleaned)) return 'BDT';
  if (cleaned.includes('INR')) return 'INR';
  if (cleaned.includes('JPY')) return 'JPY';
  return cleaned;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

export function formatConfidence(score: number | null | undefined): string {
  if (score === null || score === undefined || Number.isNaN(score)) return '—';
  return `${Math.round(score * 100)}%`;
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'completed':
      return 'Verified';
    case 'needs_review':
      return 'Needs Review';
    case 'processing':
    case 'running':
      return 'Processing';
    case 'queued':
      return 'Queued';
    case 'failed':
      return 'Failed';
    case 'uploaded':
      return 'Uploaded';
    case 'draft':
      return 'Draft';
    case 'pending_approval':
      return 'Pending Approval';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'changes_requested':
      return 'Changes Requested';
    default:
      return status.replace(/_/g, ' ');
  }
}

export function approvalLabel(status: string | null | undefined): string {
  switch (status) {
    case 'pending_approval':
      return 'Pending Approval';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'changes_requested':
      return 'Changes Requested';
    case 'draft':
    default:
      return 'Draft';
  }
}

export function docCategoryLabel(category: string | null | undefined): string {
  switch (category) {
    case 'purchase_order':
      return 'Purchase Order';
    case 'delivery_note':
      return 'Delivery Note / GRN';
    case 'spreadsheet':
      return 'Ledger Sheet';
    case 'other':
      return 'Other';
    case 'invoice':
    default:
      return 'Invoice';
  }
}

export function categoryLabel(category: string): string {
  switch (category) {
    case 'missing_field':
      return 'Missing Field';
    case 'invalid_numeric':
      return 'Invalid Numeric';
    case 'duplicate_invoice':
      return 'Duplicate Invoice';
    case 'subtotal_mismatch':
      return 'Subtotal Mismatch';
    case 'total_mismatch':
      return 'Total Mismatch';
    case 'line_item_mismatch':
      return 'Line Item Error';
    case 'currency_mismatch':
      return 'Currency Conflict';
    case 'date_invalid':
      return 'Invalid Date';
    case 'low_confidence':
      return 'Low Confidence';
    case 'poor_image_quality':
      return 'Image Quality';
    default:
      return category.replace(/_/g, ' ');
  }
}

export function csvEscape(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
