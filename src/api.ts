import type {
  AccountingExportFormat,
  ApAgingAndSpendSummary,
  ApprovalHistoryRecord,
  AuditLogRecord,
  CorrectionHistoryRecord,
  CrossVerificationRecord,
  DashboardSummary,
  DocumentCategory,
  DocumentPageRecord,
  DocumentRecord,
  EvaluationReport,
  ExportLogRecord,
  ExtractionRecord,
  ImapConfigPublic,
  LineItem,
  ProcessingJobRecord,
  SearchResultItem,
  SystemSettings,
  ValidationIssue,
} from './lib/types';

let inMemoryAuthToken: string | null = null;
const unauthorizedListeners = new Set<() => void>();

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/login')) {
      notifyUnauthorized();
    }
    const errMsg =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

async function downloadBinary(
  url: string,
  options: RequestInit,
  fallbackFilename: string
): Promise<{ filename: string; exportLogId: string | null }> {
  const headers = new Headers(options.headers);
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    if (res.status === 401) {
      notifyUnauthorized();
    }
    const text = await res.text();
    let msg = `Download failed (${res.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      if (text) msg = text;
    }
    throw new Error(msg);
  }

  const blob = await res.blob();
  const disp = res.headers.get('Content-Disposition') ?? '';
  const match = /filename="([^"]+)"/i.exec(disp);
  const filename = match?.[1] || fallbackFilename;
  const exportLogId = res.headers.get('X-Export-Log-Id');

  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(blobUrl);

  return { filename, exportLogId };
}

async function fetchBlobUrl(url: string): Promise<string> {
  const headers = new Headers();
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  const res = await fetch(url, { headers });
  if (!res.ok) {
    if (res.status === 401) {
      notifyUnauthorized();
    }
    throw new Error(`Preview unavailable (${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export const api = {
  getHealth: () =>
    request<{
      ok: boolean;
      gemini_configured: boolean;
      extraction_model: string;
      embedding_model: string;
      auth_enforced: boolean;
      queue: { pending: number; active: number };
    }>('/api/health'),

  getSession: () =>
    request<{
      auth_enforced: boolean;
      actor: string;
      role: 'admin' | 'analyst' | 'viewer';
      authenticated: boolean;
    }>('/api/auth/session'),

  login: (passcode: string, name?: string) =>
    request<{ token: string; actor: string; role: 'admin' }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ passcode, name }),
    }),

  getDashboard: () => request<DashboardSummary>('/api/dashboard'),

  listDocuments: (params: {
    status?: string;
    file_type?: string;
    approval_status?: string;
    doc_category?: string;
    search?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  } = {}) => {
    const q = new URLSearchParams();
    if (params.status && params.status !== 'all') q.set('status', params.status);
    if (params.file_type && params.file_type !== 'all') q.set('file_type', params.file_type);
    if (params.approval_status && params.approval_status !== 'all') q.set('approval_status', params.approval_status);
    if (params.doc_category && params.doc_category !== 'all') q.set('doc_category', params.doc_category);
    if (params.search) q.set('search', params.search);
    if (params.sort_by) q.set('sort_by', params.sort_by);
    if (params.sort_dir) q.set('sort_dir', params.sort_dir);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset !== undefined) q.set('offset', String(params.offset));
    return request<{ items: DocumentRecord[]; total: number }>(`/api/documents?${q.toString()}`);
  },

  uploadDocuments: (files: File[]) => {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f);
    }
    return request<{
      uploaded_count: number;
      accepted_count: number;
      rejected_count: number;
      results: Array<{ document: DocumentRecord; job_id: string | null; accepted: boolean }>;
    }>('/api/documents/upload', { method: 'POST', body: form });
  },

  getDocumentDetail: (id: string) =>
    request<{
      document: DocumentRecord;
      extraction: ExtractionRecord | null;
      validation_issues: ValidationIssue[];
      corrections: CorrectionHistoryRecord[];
      approval_history: ApprovalHistoryRecord[];
      jobs: ProcessingJobRecord[];
    }>(`/api/documents/${encodeURIComponent(id)}`),

  getDocumentPages: (id: string, limit = 10, offset = 0) =>
    request<{ items: DocumentPageRecord[]; total: number }>(
      `/api/documents/${encodeURIComponent(id)}/pages?limit=${limit}&offset=${offset}`
    ),

  fetchDocumentPreviewUrl: (id: string, page = 1, cacheKey = '') =>
    fetchBlobUrl(
      `/api/documents/${encodeURIComponent(id)}/preview?page=${page}${cacheKey ? `&v=${encodeURIComponent(cacheKey)}` : ''}`
    ),

  downloadDocumentFile: (id: string, filename: string) =>
    downloadBinary(`/api/documents/${encodeURIComponent(id)}/download`, { method: 'GET' }, filename),

  setDocumentCategory: (id: string, doc_category: DocumentCategory) =>
    request<{ document: DocumentRecord }>(`/api/documents/${encodeURIComponent(id)}/category`, {
      method: 'PATCH',
      body: JSON.stringify({ doc_category }),
    }),

  transitionApproval: (
    id: string,
    action: 'submit' | 'approve' | 'reject' | 'request_changes',
    comment?: string
  ) =>
    request<{
      document: DocumentRecord;
      history: ApprovalHistoryRecord;
      approval_history: ApprovalHistoryRecord[];
    }>(`/api/documents/${encodeURIComponent(id)}/approval`, {
      method: 'POST',
      body: JSON.stringify({ action, comment }),
    }),

  updatePaymentStatus: (
    id: string,
    action: 'mark_paid' | 'mark_unpaid' | 'snooze',
    snoozed_until?: string
  ) =>
    request<{ document: DocumentRecord; ap_summary: ApAgingAndSpendSummary }>(
      `/api/documents/${encodeURIComponent(id)}/payment`,
      {
        method: 'PATCH',
        body: JSON.stringify({ action, snoozed_until }),
      }
    ),

  deleteDocument: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  saveCorrections: (
    id: string,
    payload: {
      invoice_number?: string | null;
      po_number?: string | null;
      invoice_date?: string | null;
      due_date?: string | null;
      supplier_name?: string | null;
      customer_name?: string | null;
      subtotal?: number | null;
      tax?: number | null;
      total?: number | null;
      currency?: string | null;
      line_items?: LineItem[];
      reason?: string;
      reopen_approved?: boolean;
    }
  ) =>
    request<{
      document: DocumentRecord;
      extraction: ExtractionRecord;
      validation_issues: ValidationIssue[];
      corrections: CorrectionHistoryRecord[];
      approval_history?: ApprovalHistoryRecord[];
    }>(`/api/documents/${encodeURIComponent(id)}/extraction`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  reprocessDocument: (id: string) =>
    request<{ job: ProcessingJobRecord; document: DocumentRecord }>(
      `/api/documents/${encodeURIComponent(id)}/reprocess`,
      { method: 'POST' }
    ),

  embedDocument: (id: string) =>
    request<{ embedded: boolean; model: string }>(`/api/documents/${encodeURIComponent(id)}/embed`, {
      method: 'POST',
    }),

  listJobs: (status = 'all') =>
    request<{ items: ProcessingJobRecord[]; queue: { pending: number; active: number } }>(
      `/api/jobs?status=${encodeURIComponent(status)}`
    ),

  listValidationIssues: (params: {
    severity?: string;
    category?: string;
    approval_status?: string;
    resolved?: 'all' | 'open' | 'resolved';
  } = {}) => {
    const q = new URLSearchParams();
    if (params.severity) q.set('severity', params.severity);
    if (params.category) q.set('category', params.category);
    if (params.approval_status && params.approval_status !== 'all') q.set('approval_status', params.approval_status);
    if (params.resolved) q.set('resolved', params.resolved);
    return request<{ items: ValidationIssue[] }>(`/api/validation/issues?${q.toString()}`);
  },

  resolveIssue: (id: string, resolved: boolean) =>
    request<ValidationIssue>(`/api/validation/issues/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolved }),
    }),

  listCrossVerifications: () =>
    request<{ items: CrossVerificationRecord[] }>('/api/cross-verify'),

  comparePdfVsPdf: (leftDocumentId: string, rightDocumentId: string) =>
    request<CrossVerificationRecord>('/api/cross-verify/pdf-vs-pdf', {
      method: 'POST',
      body: JSON.stringify({
        left_document_id: leftDocumentId,
        right_document_id: rightDocumentId,
      }),
    }),

  comparePdfVsSpreadsheet: (spreadsheetDocumentId: string, pdfDocumentIds?: string[]) =>
    request<CrossVerificationRecord>('/api/cross-verify/pdf-vs-spreadsheet', {
      method: 'POST',
      body: JSON.stringify({
        spreadsheet_document_id: spreadsheetDocumentId,
        pdf_document_ids: pdfDocumentIds,
      }),
    }),

  compareThreeWay: (
    poDocumentId: string,
    deliveryNoteDocumentId: string,
    invoiceDocumentId: string
  ) =>
    request<CrossVerificationRecord>('/api/cross-verify/three-way', {
      method: 'POST',
      body: JSON.stringify({
        po_document_id: poDocumentId,
        delivery_note_document_id: deliveryNoteDocumentId,
        invoice_document_id: invoiceDocumentId,
      }),
    }),

  downloadAccountingExport: (format: AccountingExportFormat, documentIds: string[]) =>
    downloadBinary(
      '/api/exports/accounting',
      {
        method: 'POST',
        body: JSON.stringify({ format, document_ids: documentIds }),
      },
      `invoicelens-export.${format === 'tally_xml' ? 'xml' : format === 'journal_xlsx' ? 'xlsx' : 'csv'}`
    ),

  listExportHistory: () =>
    request<{ items: ExportLogRecord[] }>('/api/exports/history'),

  downloadExportLog: (id: string, filename: string) =>
    downloadBinary(`/api/exports/history/${encodeURIComponent(id)}/download`, { method: 'GET' }, filename),

  getImapConfig: () =>
    request<{ config: ImapConfigPublic }>('/api/email/imap'),

  updateImapConfig: (patch: {
    enabled?: boolean;
    host?: string;
    port?: number;
    tls?: boolean;
    username?: string;
    password?: string;
    clear_password?: boolean;
    folder?: string;
    webhook_secret?: string;
    clear_webhook_secret?: boolean;
  }) =>
    request<{ config: ImapConfigPublic }>('/api/email/imap', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  testImapConnection: (override?: {
    host?: string;
    port?: number;
    tls?: boolean;
    username?: string;
    password?: string;
  }) =>
    request<{
      result: {
        connected: boolean;
        status: 'connected' | 'not_connected';
        message: string;
        capabilities: string[];
        tested_at: string;
      };
      config: ImapConfigPublic;
    }>('/api/email/imap/test', {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    }),

  syncImapInbox: () =>
    request<{
      messages_fetched: number;
      accepted_count: number;
      rejected_count: number;
      results: Array<{ document: DocumentRecord | null; job_id: string | null; accepted: boolean }>;
    }>('/api/email/imap/sync', { method: 'POST' }),

  searchDocuments: (q: string, mode: 'keyword' | 'semantic' | 'hybrid', fileType = 'all') =>
    request<{
      query: string;
      mode: 'keyword' | 'semantic' | 'hybrid';
      items: SearchResultItem[];
      semantic_available: boolean;
      indexed_count?: number;
      semantic_error: string | null;
    }>(
      `/api/search?q=${encodeURIComponent(q)}&mode=${encodeURIComponent(mode)}&file_type=${encodeURIComponent(fileType)}`
    ),

  reindexEmbeddings: () =>
    request<{ indexed: number; skipped: number; errors: number; last_error: string | null; model: string }>(
      '/api/search/reindex',
      { method: 'POST' }
    ),

  getHistory: () =>
    request<{
      audit_logs: AuditLogRecord[];
      corrections: CorrectionHistoryRecord[];
      approval_history: ApprovalHistoryRecord[];
      export_logs: ExportLogRecord[];
      jobs: ProcessingJobRecord[];
    }>('/api/history'),

  getSettings: () =>
    request<{
      settings: SystemSettings;
      capabilities: {
        gemini_configured: boolean;
        extraction_model: string;
        embedding_model: string;
        database_engine: string;
        auth_enforced: boolean;
        supported_formats: string[];
        ocr_renderer?: string;
        ocr_page_cap?: number;
        max_upload_files?: number;
        hard_max_file_size_mb?: number;
        large_pdf_strategy: string;
        queue_recovery?: string;
      };
    }>('/api/settings'),

  updateSettings: (patch: Partial<SystemSettings>) =>
    request<{ settings: SystemSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getEvaluationReport: () =>
    request<{ available: boolean; report: EvaluationReport | null }>('/api/evaluation'),
};
