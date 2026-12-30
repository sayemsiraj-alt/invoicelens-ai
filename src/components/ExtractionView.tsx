import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileCheck2,
  Loader2,
  Lock,
  RotateCcw,
  Save,
  Send,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import {
  approvalLabel,
  categoryLabel,
  docCategoryLabel,
  formatBytes,
  formatConfidence,
  formatCurrency,
  formatDateTime,
  formatDuration,
} from '../lib/format';
import type {
  AccountingExportFormat,
  ApprovalHistoryRecord,
  CorrectionHistoryRecord,
  DocumentCategory,
  DocumentPageRecord,
  DocumentRecord,
  ExtractionRecord,
  FieldEvidence,
  LineItem,
  ValidationIssue,
} from '../lib/types';
import { EmptyState, PageHeader, SeverityText, StatusText } from './ui';

interface ExtractionViewProps {
  selectedDocumentId: string | null;
  onSelectDocument: (id: string) => void;
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
  refreshToken: number;
}

const INSPECTABLE_FIELDS = [
  { key: 'invoice_number', label: 'Invoice Number', mono: true },
  { key: 'po_number', label: 'PO / Reference Number', mono: true },
  { key: 'invoice_date', label: 'Invoice Date (YYYY-MM-DD)', mono: true },
  { key: 'due_date', label: 'Due Date (YYYY-MM-DD)', mono: true },
  { key: 'supplier_name', label: 'Supplier Name', mono: false },
  { key: 'customer_name', label: 'Customer Name', mono: false },
  { key: 'subtotal', label: 'Subtotal', mono: true, type: 'number' },
  { key: 'tax', label: 'Tax', mono: true, type: 'number' },
  { key: 'total', label: 'Total', mono: true, type: 'number' },
  { key: 'currency', label: 'Currency (ISO 3-letter)', mono: true },
] as const;

type FieldKey = (typeof INSPECTABLE_FIELDS)[number]['key'];

function renderHighlightedSnippet(snippet: string | null | undefined, targetValue: string | null | undefined) {
  if (!snippet) return null;
  const trimmed = targetValue?.trim() ?? '';
  if (!trimmed || trimmed.length < 2) {
    return <span>{snippet}</span>;
  }
  const lowerSnippet = snippet.toLowerCase();
  const lowerTarget = trimmed.toLowerCase();
  const matchIdx = lowerSnippet.indexOf(lowerTarget);
  if (matchIdx === -1) {
    return <span>{snippet}</span>;
  }
  const before = snippet.slice(0, matchIdx);
  const hit = snippet.slice(matchIdx, matchIdx + trimmed.length);
  const after = snippet.slice(matchIdx + trimmed.length);
  return (
    <>
      <span>{before}</span>
      <mark className="bg-[#D1FAE5] text-[#065F46] font-semibold px-1 py-0.5 rounded">{hit}</mark>
      <span>{after}</span>
    </>
  );
}

export function ExtractionView({
  selectedDocumentId,
  onSelectDocument,
  onNotify,
  refreshToken,
}: ExtractionViewProps) {
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [doc, setDoc] = useState<DocumentRecord | null>(null);
  const [extraction, setExtraction] = useState<ExtractionRecord | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [corrections, setCorrections] = useState<CorrectionHistoryRecord[]>([]);
  const [approvalHistory, setApprovalHistory] = useState<ApprovalHistoryRecord[]>([]);
  const [pages, setPages] = useState<DocumentPageRecord[]>([]);
  const [totalPages, setTotalPages] = useState(0);
  const [pageOffset, setPageOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalComment, setApprovalComment] = useState('');
  const [reopenApproved, setReopenApproved] = useState(false);
  const [exportBusy, setExportBusy] = useState<AccountingExportFormat | null>(null);
  const [rightTab, setRightTab] = useState<'evidence' | 'text' | 'json' | 'corrections' | 'approvals'>('evidence');
  const [selectedEvidenceField, setSelectedEvidenceField] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);

  // Editable form state
  const [form, setForm] = useState({
    invoice_number: '',
    po_number: '',
    invoice_date: '',
    due_date: '',
    supplier_name: '',
    customer_name: '',
    subtotal: '',
    tax: '',
    total: '',
    currency: '',
    reason: '',
  });
  const [lineItems, setLineItems] = useState<LineItem[]>([]);

  useEffect(() => {
    void api
      .listDocuments({ limit: 100 })
      .then((res) => {
        setDocs(res.items);
        if (!selectedDocumentId && res.items.length > 0) {
          const preferred =
            res.items.find((d) => d.file_type === 'pdf' && d.status === 'needs_review') ??
            res.items.find((d) => d.file_type === 'pdf' && d.status !== 'failed') ??
            res.items[0];
          onSelectDocument(preferred.id);
        }
      })
      .catch(() => {
        // Global auth / error handlers surface failures cleanly
      });
  }, [refreshToken]);

  const loadDetail = async (id: string) => {
    setLoading(true);
    setPreviewError(false);
    try {
      const [detail, pagesRes] = await Promise.all([
        api.getDocumentDetail(id),
        api.getDocumentPages(id, 10, pageOffset),
      ]);
      setDoc(detail.document);
      setExtraction(detail.extraction);
      setIssues(detail.validation_issues);
      setCorrections(detail.corrections);
      setApprovalHistory(detail.approval_history ?? []);
      setPages(pagesRes.items);
      setTotalPages(pagesRes.total);
      setReopenApproved(false);

      const ext = detail.extraction;
      setForm({
        invoice_number: ext?.invoice_number ?? '',
        po_number: ext?.po_number ?? '',
        invoice_date: ext?.invoice_date ?? '',
        due_date: ext?.due_date ?? '',
        supplier_name: ext?.supplier_name ?? '',
        customer_name: ext?.customer_name ?? '',
        subtotal: ext?.subtotal !== null && ext?.subtotal !== undefined ? String(ext.subtotal) : '',
        tax: ext?.tax !== null && ext?.tax !== undefined ? String(ext.tax) : '',
        total: ext?.total !== null && ext?.total !== undefined ? String(ext.total) : '',
        currency: ext?.currency ?? '',
        reason: '',
      });
      setLineItems(ext?.line_items ?? []);

      if (ext?.field_evidence && ext.field_evidence.length > 0) {
        setSelectedEvidenceField((prev) =>
          prev && ext.field_evidence.some((ev) => ev.field === prev)
            ? prev
            : ext.field_evidence[0].field
        );
      } else {
        setSelectedEvidenceField(null);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load extraction detail.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedDocumentId) {
      void loadDetail(selectedDocumentId);
    }
  }, [selectedDocumentId, pageOffset, refreshToken]);

  const parseNumOrNull = (val: string): number | null => {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  };

  const isLocked = doc?.approval_status === 'approved';
  const editDisabled = isLocked && !reopenApproved;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doc) return;
    if (isLocked && !reopenApproved) {
      onNotify('error', 'Approved record is edit-locked. Enable "Reopen & edit" with an audit reason.');
      return;
    }
    if (isLocked && reopenApproved && form.reason.trim().length < 3) {
      onNotify('error', 'Provide an audit reason (at least 3 characters) to modify an approved record.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.saveCorrections(doc.id, {
        invoice_number: form.invoice_number.trim() || null,
        po_number: form.po_number.trim() || null,
        invoice_date: form.invoice_date.trim() || null,
        due_date: form.due_date.trim() || null,
        supplier_name: form.supplier_name.trim() || null,
        customer_name: form.customer_name.trim() || null,
        subtotal: parseNumOrNull(form.subtotal),
        tax: parseNumOrNull(form.tax),
        total: parseNumOrNull(form.total),
        currency: form.currency.trim().toUpperCase() || null,
        line_items: lineItems,
        reason: form.reason.trim() || 'Manual review correction',
        reopen_approved: reopenApproved,
      });
      setDoc(res.document);
      setExtraction(res.extraction);
      setIssues(res.validation_issues);
      setCorrections(res.corrections);
      if (res.approval_history) setApprovalHistory(res.approval_history);
      setForm((prev) => ({ ...prev, reason: '' }));
      setReopenApproved(false);
      onNotify(
        'success',
        reopenApproved
          ? 'Approved record reopened to Changes Requested and corrections saved.'
          : 'Corrections saved and financial validation re-run.'
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save corrections.');
    } finally {
      setSaving(false);
    }
  };

  const handleCategoryChange = async (nextCategory: DocumentCategory) => {
    if (!doc) return;
    try {
      const res = await api.setDocumentCategory(doc.id, nextCategory);
      setDoc((prev) => (prev ? { ...prev, doc_category: res.document.doc_category } : res.document));
      onNotify('success', `Document tagged as ${docCategoryLabel(nextCategory)}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update category.');
    }
  };

  const handleApprovalAction = async (action: 'submit' | 'approve' | 'reject' | 'request_changes') => {
    if (!doc) return;
    setApprovalBusy(true);
    try {
      const res = await api.transitionApproval(doc.id, action, approvalComment.trim() || undefined);
      setDoc((prev) =>
        prev
          ? {
              ...prev,
              approval_status: res.document.approval_status,
              approval_updated_by: res.document.approval_updated_by,
              approval_updated_at: res.document.approval_updated_at,
            }
          : res.document
      );
      setApprovalHistory(res.approval_history);
      setApprovalComment('');
      setReopenApproved(false);
      onNotify('success', `Approval status updated to ${approvalLabel(res.document.approval_status)}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Approval update failed.');
    } finally {
      setApprovalBusy(false);
    }
  };

  const handleAccountingExport = async (format: AccountingExportFormat) => {
    if (!doc) return;
    setExportBusy(format);
    try {
      const res = await api.downloadAccountingExport(format, [doc.id]);
      onNotify('success', `Exported ${res.filename} and logged to export history.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Accounting export failed.');
    } finally {
      setExportBusy(null);
    }
  };

  const handleReprocess = async () => {
    if (!doc) return;
    try {
      await api.reprocessDocument(doc.id);
      onNotify('success', `Re-queued "${doc.original_name}" for processing.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Reprocess failed.');
    }
  };

  const handleExportJson = () => {
    if (!doc || !extraction) return;
    const payload = {
      document: {
        id: doc.id,
        filename: doc.original_name,
        file_type: doc.file_type,
        doc_category: doc.doc_category,
        approval_status: doc.approval_status,
        page_count: doc.page_count,
        extraction_method: doc.extraction_method,
      },
      extraction: {
        invoice_number: extraction.invoice_number,
        po_number: extraction.po_number,
        invoice_date: extraction.invoice_date,
        due_date: extraction.due_date,
        supplier_name: extraction.supplier_name,
        customer_name: extraction.customer_name,
        subtotal: extraction.subtotal,
        tax: extraction.tax,
        total: extraction.total,
        currency: extraction.currency,
        overall_confidence: extraction.overall_confidence,
        line_items: extraction.line_items,
        field_evidence: extraction.field_evidence,
      },
      validation_issues: issues,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.original_name}.extraction.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const findEvidence = (field: string): FieldEvidence | undefined => {
    return extraction?.field_evidence?.find((e) => e.field === field);
  };

  const activeEvidence = useMemo(() => {
    if (!extraction?.field_evidence) return null;
    if (!selectedEvidenceField) return extraction.field_evidence[0] ?? null;
    return extraction.field_evidence.find((e) => e.field === selectedEvidenceField) ?? null;
  }, [extraction, selectedEvidenceField]);

  const activeFieldValue = useMemo(() => {
    if (!selectedEvidenceField) return null;
    if (selectedEvidenceField in form) {
      return form[selectedEvidenceField as FieldKey] || null;
    }
    return null;
  }, [selectedEvidenceField, form]);

  const previewPageNumber = activeEvidence?.page ?? 1;
  const isImageOrPdf = doc ? ['pdf', 'png', 'jpg', 'tiff'].includes(doc.file_type) : false;

  useEffect(() => {
    if (!doc || !isImageOrPdf || doc.status === 'failed') {
      setPreviewUrl(null);
      return;
    }
    let cancelled = false;
    let createdUrl: string | null = null;
    setPreviewError(false);
    api
      .fetchDocumentPreviewUrl(doc.id, previewPageNumber, doc.updated_at)
      .then((blobUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        createdUrl = blobUrl;
        setPreviewUrl(blobUrl);
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewUrl(null);
          setPreviewError(true);
        }
      });
    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [doc?.id, doc?.status, doc?.updated_at, isImageOrPdf, previewPageNumber, refreshToken]);

  const inspectField = (fieldKey: string) => {
    setSelectedEvidenceField(fieldKey);
    setPreviewError(false);
    setRightTab('evidence');
  };

  return (
    <div>
      <PageHeader
        title="Extraction Results"
        subtitle="Click any extracted field to inspect verbatim source evidence & page previews, manage approval sign-off, or export accounting vouchers."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select document to inspect"
              value={selectedDocumentId ?? ''}
              onChange={(e) => {
                setPageOffset(0);
                onSelectDocument(e.target.value);
              }}
              className="px-3 py-2 text-xs bg-white border border-[#E2E8F0] rounded-lg text-[#0F172A] max-w-[260px]"
            >
              {docs.length === 0 && <option value="">No documents</option>}
              {docs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.original_name}
                </option>
              ))}
            </select>
            {doc && (
              <>
                <button
                  type="button"
                  onClick={handleExportJson}
                  disabled={!extraction}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#475569] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg disabled:opacity-40 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Export JSON
                </button>
                <button
                  type="button"
                  onClick={handleReprocess}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#475569] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  Reprocess
                </button>
              </>
            )}
          </div>
        }
      />

      {!selectedDocumentId || (!doc && !loading) ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg">
          <EmptyState
            title="Select a document to inspect"
            description="Choose any processed invoice, receipt, or spreadsheet from the selector above."
          />
        </div>
      ) : loading ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-12 text-center text-sm text-[#64748B]">
          <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
          Loading extracted record…
        </div>
      ) : doc ? (
        <div className="space-y-5">
          {/* Document metadata & Accounting Export Bar */}
          <div className="bg-white border border-[#DFE6E2] rounded-xl px-5 py-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-base font-semibold text-[#0F1C17] truncate">{doc.original_name}</h2>
                  <StatusText status={doc.status} />
                  <StatusText status={doc.approval_status ?? 'draft'} />
                </div>
                <p className="mt-1 text-xs text-[#556860] tabular-nums">
                  {doc.file_type.toUpperCase()} · {formatBytes(doc.file_size)} ·{' '}
                  {doc.page_count} page{doc.page_count === 1 ? '' : 's'} ·{' '}
                  {formatDuration(doc.processing_time_ms)} · Method: {doc.extraction_method ?? '—'}
                  {doc.quality_score !== null ? ` · Scan quality ${Math.round(doc.quality_score * 100)}%` : ''}
                </p>
                {doc.source_email_metadata && (
                  <p className="mt-1 text-[11.5px] text-[#065F46] font-mono">
                    Email source ({doc.source_email_metadata.source_type ?? 'email'}):{' '}
                    {doc.source_email_metadata.from ?? 'unknown sender'} · &ldquo;
                    {doc.source_email_metadata.subject ?? 'No subject'}&rdquo;
                  </p>
                )}
                {doc.error_message && (
                  <p className="mt-2 text-xs text-[#B91C1C] font-medium">
                    {doc.error_message}
                    {doc.error_code === 'ENCRYPTED_PDF'
                      ? ' Password-protected PDFs have no unlock flow in this build; upload an unlocked copy to process.'
                      : ''}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 shrink-0">
                <div>
                  <label htmlFor="doc-category-select" className="block text-[11px] font-medium text-[#556860] mb-1">
                    Document Category
                  </label>
                  <select
                    id="doc-category-select"
                    value={doc.doc_category ?? 'invoice'}
                    onChange={(e) => void handleCategoryChange(e.target.value as DocumentCategory)}
                    className="px-2.5 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
                  >
                    <option value="invoice">Invoice</option>
                    <option value="purchase_order">Purchase Order</option>
                    <option value="delivery_note">Delivery Note / GRN</option>
                    <option value="spreadsheet">Ledger Sheet</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div className="text-right">
                  <p className="text-[11px] text-[#556860]">Confidence</p>
                  <p className="font-mono text-lg font-semibold text-[#0F1C17] tabular-nums">
                    {formatConfidence(extraction?.overall_confidence)}
                  </p>
                </div>
              </div>
            </div>

            {/* Approval Workflow & Accounting Exports strip */}
            <div className="pt-3 border-t border-[#EDF1EF] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                <input
                  type="text"
                  value={approvalComment}
                  onChange={(e) => setApprovalComment(e.target.value)}
                  placeholder="Optional approval comment or rejection note…"
                  aria-label="Approval workflow comment"
                  className="px-3 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17] min-w-[210px] flex-1 max-w-[340px]"
                />
                {(doc.approval_status === 'draft' ||
                  doc.approval_status === 'changes_requested' ||
                  doc.approval_status === 'rejected') && (
                  <button
                    type="button"
                    disabled={approvalBusy}
                    onClick={() => void handleApprovalAction('submit')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-50 rounded-lg whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    Submit for Approval
                  </button>
                )}
                {doc.approval_status === 'pending_approval' && (
                  <>
                    <button
                      type="button"
                      disabled={approvalBusy}
                      onClick={() => void handleApprovalAction('approve')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-50 rounded-lg whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={approvalBusy}
                      onClick={() => void handleApprovalAction('request_changes')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#B45309] bg-[#FFFBEB] hover:bg-[#FEF3C7] border border-[#FDE68A] disabled:opacity-50 rounded-lg whitespace-nowrap"
                    >
                      Request Changes
                    </button>
                    <button
                      type="button"
                      disabled={approvalBusy}
                      onClick={() => void handleApprovalAction('reject')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#B91C1C] bg-[#FEF2F2] hover:bg-[#FEE2E2] border border-[#FECACA] disabled:opacity-50 rounded-lg whitespace-nowrap"
                    >
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      Reject
                    </button>
                  </>
                )}
                {doc.approval_status === 'approved' && (
                  <button
                    type="button"
                    disabled={approvalBusy}
                    onClick={() => void handleApprovalAction('request_changes')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#B45309] bg-[#FFFBEB] hover:bg-[#FEF3C7] border border-[#FDE68A] disabled:opacity-50 rounded-lg whitespace-nowrap"
                  >
                    Reopen Approval
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <span className="text-[11px] font-medium text-[#556860] mr-1">Accounting Export:</span>
                {(
                  [
                    { id: 'tally_xml', label: 'Tally XML' },
                    { id: 'quickbooks_csv', label: 'QuickBooks CSV' },
                    { id: 'journal_xlsx', label: 'Journal XLSX' },
                    { id: 'journal_csv', label: 'Journal CSV' },
                  ] as const
                ).map((fmt) => (
                  <button
                    key={fmt.id}
                    type="button"
                    disabled={!extraction || exportBusy !== null}
                    onClick={() => void handleAccountingExport(fmt.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium text-[#2F4039] bg-white hover:bg-[#ECFDF5] hover:text-[#065F46] hover:border-[#10B981] border border-[#DFE6E2] rounded-lg disabled:opacity-40 whitespace-nowrap"
                  >
                    {exportBusy === fmt.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <FileCheck2 className="w-3 h-3" aria-hidden="true" />
                    )}
                    {fmt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Open Validation Banner */}
          {issues.filter((i) => !i.resolved).length > 0 && (
            <section className="bg-white border border-[#FDE68A] rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-[#FDE68A] bg-[#FFFBEB] flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#92400E]">
                  {issues.filter((i) => !i.resolved).length} Open Validation Finding
                  {issues.filter((i) => !i.resolved).length === 1 ? '' : 's'}
                </h3>
                <span className="text-xs text-[#92400E]">Correct values below to re-validate</span>
              </div>
              <ul className="divide-y divide-[#E2E8F0]">
                {issues
                  .filter((i) => !i.resolved)
                  .map((issue) => (
                    <li key={issue.id} className="px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <SeverityText severity={issue.severity} />
                        <span className="font-medium text-[#0F172A]">{categoryLabel(issue.category)}:</span>
                        <span className="text-[#475569]">{issue.message}</span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.resolveIssue(issue.id, true);
                          void loadDetail(doc.id);
                          onNotify('success', 'Validation issue marked resolved.');
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0F172A] border border-[#E2E8F0] rounded hover:bg-[#F8FAFC] shrink-0"
                      >
                        <Check className="w-3 h-3" aria-hidden="true" />
                        Mark resolved
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          )}

          {/* Split Panel */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Left: Editable Structured Extraction Form */}
            <form
              onSubmit={handleSave}
              className="xl:col-span-6 bg-white border border-[#DFE6E2] rounded-xl overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-[#DFE6E2] flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#0F1C17]">Structured Invoice Fields</h3>
                  <p className="text-[11px] text-[#556860]">Click any field to inspect source evidence on the right</p>
                </div>
                <span className="text-xs text-[#556860] font-mono">
                  {extraction?.model_used ?? '—'}
                </span>
              </div>

              {isLocked && (
                <div className="px-5 py-3 bg-[#ECFDF5] border-b border-[#BFE8D5] flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-[#065F46]">
                    <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      <strong>Approved record locked.</strong> Editing requires reopening approval with an audit reason.
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 font-semibold text-[#047857] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reopenApproved}
                      onChange={(e) => setReopenApproved(e.target.checked)}
                      className="rounded border-[#10B981]"
                    />
                    Reopen &amp; edit
                  </label>
                </div>
              )}

              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                {INSPECTABLE_FIELDS.map((field) => {
                  const ev = findEvidence(field.key);
                  const isSelected = selectedEvidenceField === field.key;
                  return (
                    <div
                      key={field.key}
                      className={`rounded-lg p-2 -m-2 transition-colors ${
                        isSelected ? 'bg-[#ECFDF5]/60 ring-1 ring-[#10B981]/50' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label
                          htmlFor={`field-${field.key}`}
                          className="block text-xs font-medium text-[#475569]"
                        >
                          {field.label}
                        </label>
                        <button
                          type="button"
                          onClick={() => inspectField(field.key)}
                          className={`inline-flex items-center gap-1 text-[10.5px] font-medium px-1.5 py-0.5 rounded transition-colors ${
                            isSelected
                              ? 'bg-[#059669] text-white'
                              : ev
                                ? 'text-[#047857] bg-[#ECFDF5] hover:bg-[#D1FAE5]'
                                : 'text-[#64748B] hover:text-[#0F172A]'
                          }`}
                        >
                          <Eye className="w-2.5 h-2.5" aria-hidden="true" />
                          {ev?.bbox ? `p.${ev.page ?? 1} bbox` : ev ? `p.${ev.page ?? 1}` : 'Inspect'}
                        </button>
                      </div>
                      <input
                        id={`field-${field.key}`}
                        type={field.key === 'subtotal' || field.key === 'tax' || field.key === 'total' ? 'number' : 'text'}
                        step="0.01"
                        readOnly={editDisabled}
                        onFocus={() => inspectField(field.key)}
                        value={form[field.key]}
                        onChange={(e) => setForm((p) => ({ ...p, [field.key]: e.target.value }))}
                        placeholder="null"
                        className={`w-full px-3 py-2 text-sm border rounded-lg text-[#0F1C17] placeholder:text-[#94A3B8] ${
                          editDisabled ? 'bg-[#F1F5F9] border-[#E2E8F0] cursor-not-allowed' : 'bg-[#F8FAF9] border-[#DFE6E2]'
                        } ${field.mono ? 'font-mono tabular-nums' : ''}`}
                      />
                      {ev?.snippet && (
                        <button
                          type="button"
                          onClick={() => inspectField(field.key)}
                          className="mt-1 text-[11px] text-[#556860] hover:text-[#047857] truncate block w-full text-left"
                          title={ev.snippet}
                        >
                          Evidence: {ev.page ? `p.${ev.page}: ` : ''}&ldquo;{ev.snippet}&rdquo;
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Line Items Table */}
              <div className="border-t border-[#DFE6E2]">
                <div className="px-5 py-3 flex items-center justify-between bg-[#F8FAF9]">
                  <h4 className="text-xs font-semibold text-[#0F1C17]">
                    Line Items ({lineItems.length})
                  </h4>
                  <button
                    type="button"
                    disabled={editDisabled}
                    onClick={() =>
                      setLineItems((prev) => [
                        ...prev,
                        {
                          description: '',
                          quantity: 1,
                          unit_price: 0,
                          amount: 0,
                          currency: form.currency || null,
                          source_page: 1,
                          confidence: 1,
                        },
                      ])
                    }
                    className="text-xs font-medium text-[#047857] hover:underline disabled:opacity-40"
                  >
                    + Add row
                  </button>
                </div>
                {lineItems.length === 0 ? (
                  <p className="px-5 py-4 text-xs text-[#64748B]">No line items extracted.</p>
                ) : (
                  <div className="overflow-x-auto data-scroll">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-y border-[#DFE6E2] text-[#556860]">
                          <th className="px-4 py-2 font-medium">Description</th>
                          <th className="px-2 py-2 font-medium text-right">Qty</th>
                          <th className="px-2 py-2 font-medium text-right">Unit</th>
                          <th className="px-4 py-2 font-medium text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EDF1EF]">
                        {lineItems.map((item, idx) => (
                          <tr
                            key={idx}
                            onClick={() => inspectField(findEvidence('line_items') ? 'line_items' : 'total')}
                            className="hover:bg-[#F6FBF8] cursor-pointer"
                          >
                            <td className="px-4 py-2 min-w-[160px]">
                              <input
                                type="text"
                                readOnly={editDisabled}
                                aria-label={`Line item ${idx + 1} description`}
                                value={item.description ?? ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setLineItems((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, description: val } : row))
                                  );
                                }}
                                className="w-full px-2 py-1 border border-transparent hover:border-[#DFE6E2] focus:border-[#059669] rounded bg-transparent text-[#0F1C17]"
                              />
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums w-16">
                              <input
                                type="number"
                                step="any"
                                readOnly={editDisabled}
                                aria-label={`Line item ${idx + 1} quantity`}
                                value={item.quantity ?? ''}
                                onChange={(e) => {
                                  const n = e.target.value === '' ? null : Number(e.target.value);
                                  setLineItems((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, quantity: n } : row))
                                  );
                                }}
                                className="w-14 text-right px-1.5 py-1 border border-transparent hover:border-[#DFE6E2] focus:border-[#059669] rounded bg-transparent"
                              />
                            </td>
                            <td className="px-2 py-2 text-right font-mono tabular-nums w-24">
                              <input
                                type="number"
                                step="0.01"
                                readOnly={editDisabled}
                                aria-label={`Line item ${idx + 1} unit price`}
                                value={item.unit_price ?? ''}
                                onChange={(e) => {
                                  const n = e.target.value === '' ? null : Number(e.target.value);
                                  setLineItems((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, unit_price: n } : row))
                                  );
                                }}
                                className="w-20 text-right px-1.5 py-1 border border-transparent hover:border-[#DFE6E2] focus:border-[#059669] rounded bg-transparent"
                              />
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums w-24">
                              <input
                                type="number"
                                step="0.01"
                                readOnly={editDisabled}
                                aria-label={`Line item ${idx + 1} amount`}
                                value={item.amount ?? ''}
                                onChange={(e) => {
                                  const n = e.target.value === '' ? null : Number(e.target.value);
                                  setLineItems((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, amount: n } : row))
                                  );
                                }}
                                className="w-20 text-right px-1.5 py-1 border border-transparent hover:border-[#DFE6E2] focus:border-[#059669] rounded bg-transparent font-medium text-[#0F1C17]"
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="p-5 border-t border-[#DFE6E2] bg-[#F8FAF9] flex flex-col sm:flex-row sm:items-center gap-3">
                <input
                  type="text"
                  disabled={editDisabled}
                  value={form.reason}
                  onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))}
                  placeholder={
                    isLocked
                      ? 'Audit reason required when Reopen & edit is enabled'
                      : 'Reason for manual correction (recorded in audit trail)'
                  }
                  aria-label="Reason for manual correction"
                  className="flex-1 px-3 py-2 text-xs bg-white border border-[#DFE6E2] rounded-lg text-[#0F1C17] disabled:bg-[#F1F5F9]"
                />
                <button
                  type="submit"
                  disabled={saving || editDisabled}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-50 rounded-lg whitespace-nowrap"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  {reopenApproved ? 'Reopen & Save' : 'Save & Re-validate'}
                </button>
              </div>
            </form>

            {/* Right: Evidence Inspector / Source Text / Raw JSON / Corrections / Approvals */}
            <section className="xl:col-span-6 bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#DFE6E2] flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F7F5] rounded-lg">
                  {[
                    { id: 'evidence', label: 'Evidence View' },
                    { id: 'text', label: 'Source Text' },
                    { id: 'json', label: 'Structured JSON' },
                    { id: 'corrections', label: `Corrections (${corrections.length})` },
                    { id: 'approvals', label: `Approvals (${approvalHistory.length})` },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setRightTab(tab.id as typeof rightTab)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                        rightTab === tab.id
                          ? 'bg-white text-[#065F46] font-semibold shadow-xs'
                          : 'text-[#556860] hover:text-[#0F1C17]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void api.downloadDocumentFile(doc.id, doc.original_name).catch((err) => {
                      onNotify('error', err instanceof Error ? err.message : 'Download failed.');
                    });
                  }}
                  className="text-xs font-medium text-[#047857] hover:underline whitespace-nowrap"
                >
                  Download file
                </button>
              </div>

              {rightTab === 'evidence' && (
                <div className="p-5 space-y-4 max-h-[760px] overflow-y-auto data-scroll">
                  {/* Field Switcher Pills */}
                  {extraction?.field_evidence && extraction.field_evidence.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {extraction.field_evidence.map((ev) => (
                        <button
                          key={ev.field}
                          type="button"
                          onClick={() => inspectField(ev.field)}
                          className={`px-2.5 py-1 text-[11px] font-mono rounded-md border transition-colors ${
                            selectedEvidenceField === ev.field
                              ? 'bg-[#ECFDF5] border-[#10B981] text-[#065F46] font-semibold'
                              : 'bg-[#F8FAF9] border-[#DFE6E2] text-[#556860] hover:text-[#0F1C17]'
                          }`}
                        >
                          {ev.field}
                          {ev.bbox ? ' · bbox' : ''}
                        </button>
                      ))}
                    </div>
                  )}

                  {!activeEvidence ? (
                    <div className="border border-[#DFE6E2] rounded-lg p-4 bg-[#F8FAF9] text-xs text-[#556860]">
                      <p className="font-semibold text-[#0F1C17]">
                        {selectedEvidenceField
                          ? `No stored snippet metadata for "${selectedEvidenceField}"`
                          : 'Select an extracted field on the left to inspect evidence'}
                      </p>
                      <p className="mt-1">
                        Switch to &ldquo;Source Text&rdquo; to inspect raw extracted pages/sheets directly, or select a field with stored evidence pills above.
                      </p>
                    </div>
                  ) : (
                    <div className="border border-[#DFE6E2] rounded-lg p-4 bg-[#F8FAF9] space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-mono font-semibold text-[#065F46]">{activeEvidence.field}</span>
                          {activeFieldValue && (
                            <span className="ml-2 font-mono text-[#0F1C17]">= {activeFieldValue}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 font-mono text-[11px] text-[#556860] tabular-nums">
                          <span>Page {activeEvidence.page ?? 1}</span>
                          <span>
                            Confidence:{' '}
                            <strong className="text-[#0F1C17]">
                              {formatConfidence(activeEvidence.confidence)}
                            </strong>
                          </span>
                        </div>
                      </div>

                      <div className="bg-white border border-[#DFE6E2] rounded-lg p-3 text-xs font-mono text-[#1E293B] leading-relaxed">
                        {activeEvidence.snippet ? (
                          renderHighlightedSnippet(activeEvidence.snippet, activeFieldValue)
                        ) : (
                          <span className="text-[#64748B]">(No verbatim snippet recorded for this field)</span>
                        )}
                      </div>

                      {activeEvidence.bbox ? (
                        <div className="text-[11px] text-[#047857] font-mono">
                          Coordinate bounding box verified (normalized x={activeEvidence.bbox.x.toFixed(3)}, y=
                          {activeEvidence.bbox.y.toFixed(3)}, w={activeEvidence.bbox.width.toFixed(3)}, h=
                          {activeEvidence.bbox.height.toFixed(3)}).
                        </div>
                      ) : (
                        <div className="rounded-md bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2 text-[11.5px] text-[#92400E]">
                          Bounding-box coordinates are unavailable for this field/document — displaying page &amp; text snippet evidence only.
                        </div>
                      )}
                    </div>
                  )}

                  {/* Page Visual Preview + Real SVG Bounding Box Overlay Only When Available */}
                  {isImageOrPdf ? (
                    <div className="border border-[#DFE6E2] rounded-lg overflow-hidden bg-[#F8FAF9]">
                      <div className="px-3.5 py-2 border-b border-[#DFE6E2] flex items-center justify-between text-[11.5px] text-[#556860]">
                        <span>
                          Document Preview — Page {previewPageNumber}
                        </span>
                        <span className="font-mono">
                          {activeEvidence?.bbox ? 'SVG Bounding Box Active' : 'Snippet Evidence Mode'}
                        </span>
                      </div>
                      {previewError ? (
                        <div className="p-6 text-center text-xs text-[#64748B]">
                          Visual page preview could not be rendered for this file (corrupted or unsupported raster page). Use the Source Text tab.
                        </div>
                      ) : !previewUrl ? (
                        <div className="p-8 text-center text-xs text-[#64748B]">
                          <Loader2 className="w-4 h-4 animate-spin mx-auto mb-1.5" />
                          Rendering page preview…
                        </div>
                      ) : (
                        <div className="p-3 flex justify-center bg-[#EDF2EF]/60">
                          <div className="relative inline-block max-w-full shadow-sm border border-[#DFE6E2] bg-white">
                            <img
                              src={previewUrl}
                              alt={`Page ${previewPageNumber} preview of ${doc.original_name}`}
                              onError={() => setPreviewError(true)}
                              className="block max-h-[480px] w-auto max-w-full"
                            />
                            {activeEvidence?.bbox && (
                              <svg
                                viewBox="0 0 1000 1000"
                                preserveAspectRatio="none"
                                aria-label="Real field bounding box highlight"
                                className="absolute inset-0 w-full h-full pointer-events-none"
                              >
                                <rect
                                  x={activeEvidence.bbox.x * 1000}
                                  y={activeEvidence.bbox.y * 1000}
                                  width={Math.max(activeEvidence.bbox.width * 1000, 12)}
                                  height={Math.max(activeEvidence.bbox.height * 1000, 14)}
                                  fill="rgba(16, 185, 129, 0.22)"
                                  stroke="#059669"
                                  strokeWidth="4"
                                  rx="4"
                                />
                              </svg>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="border border-[#DFE6E2] rounded-lg p-4 text-xs text-[#556860] bg-[#F8FAF9]">
                      Page image preview applies to PDF and scanned image files. Spreadsheet and email files show row/sheet snippet evidence above and full tabular text under &ldquo;Source Text&rdquo;.
                    </div>
                  )}
                </div>
              )}

              {rightTab === 'text' && (
                <div className="divide-y divide-[#DFE6E2] max-h-[680px] overflow-y-auto data-scroll">
                  {pages.length === 0 ? (
                    <EmptyState
                      title="No extracted text available"
                      description="This document has not produced readable text yet or failed integrity checks."
                    />
                  ) : (
                    pages.map((p) => (
                      <div key={p.id} className="p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B] mb-2">
                          <span className="font-semibold text-[#0F172A]">
                            {p.sheet_name ? `Sheet: ${p.sheet_name}` : `Page ${p.page_number}`}
                            {p.is_scanned ? ' · Scanned OCR' : ''}
                          </span>
                          <span className="font-mono tabular-nums text-right">
                            {p.ocr_engine ?? p.extraction_source}
                            {p.confidence !== null && p.confidence !== undefined
                              ? ` · ${Math.round(p.confidence * 100)}% conf`
                              : ''}
                            {` · ${p.char_count.toLocaleString()} chars`}
                          </span>
                        </div>
                        <pre className="text-xs font-mono text-[#334155] whitespace-pre-wrap leading-relaxed bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg p-3.5 overflow-x-auto">
                          {p.raw_text || '(Blank or unreadable page)'}
                        </pre>
                      </div>
                    ))
                  )}
                  {totalPages > 10 && (
                    <div className="px-5 py-3 flex items-center justify-between text-xs text-[#64748B]">
                      <span>
                        Showing pages {pageOffset + 1}–{Math.min(pageOffset + 10, totalPages)} of {totalPages}
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={pageOffset === 0}
                          onClick={() => setPageOffset(Math.max(0, pageOffset - 10))}
                          className="px-2.5 py-1 border border-[#E2E8F0] rounded disabled:opacity-40"
                        >
                          Prev
                        </button>
                        <button
                          type="button"
                          disabled={pageOffset + 10 >= totalPages}
                          onClick={() => setPageOffset(pageOffset + 10)}
                          className="px-2.5 py-1 border border-[#E2E8F0] rounded disabled:opacity-40"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {rightTab === 'json' && (
                <div className="p-5 max-h-[680px] overflow-y-auto data-scroll">
                  <pre className="text-xs font-mono text-[#0F172A] bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg p-4 overflow-x-auto">
                    {JSON.stringify(
                      extraction
                        ? {
                            invoice_number: extraction.invoice_number,
                            po_number: extraction.po_number,
                            invoice_date: extraction.invoice_date,
                            due_date: extraction.due_date,
                            supplier_name: extraction.supplier_name,
                            customer_name: extraction.customer_name,
                            subtotal: extraction.subtotal,
                            tax: extraction.tax,
                            total: extraction.total,
                            currency: extraction.currency,
                            overall_confidence: extraction.overall_confidence,
                            line_items: extraction.line_items,
                            field_evidence: extraction.field_evidence,
                          }
                        : null,
                      null,
                      2
                    )}
                  </pre>
                  {extraction && extraction.spreadsheet_records.length > 0 && (
                    <div className="mt-4">
                      <h4 className="text-xs font-semibold text-[#0F172A] mb-2">
                        Parsed Spreadsheet Records ({extraction.spreadsheet_records.length})
                      </h4>
                      <div className="overflow-x-auto border border-[#DFE6E2] rounded-lg">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-[#F8FAF9] border-b border-[#DFE6E2] text-[#64748B]">
                              <th className="px-3 py-2">Sheet / Row</th>
                              <th className="px-3 py-2">Invoice #</th>
                              <th className="px-3 py-2">Supplier</th>
                              <th className="px-3 py-2 text-right">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#EDF1EF]">
                            {extraction.spreadsheet_records.map((r, idx) => (
                              <tr key={idx}>
                                <td className="px-3 py-2 font-mono text-[#64748B]">
                                  {r.sheet_name} #{r.row_index}
                                </td>
                                <td className="px-3 py-2 font-mono text-[#0F172A]">{r.invoice_number ?? '—'}</td>
                                <td className="px-3 py-2 text-[#334155]">{r.supplier_name ?? '—'}</td>
                                <td className="px-3 py-2 font-mono tabular-nums text-right">
                                  {formatCurrency(r.total, r.currency)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {rightTab === 'corrections' && (
                <div>
                  {corrections.length === 0 ? (
                    <EmptyState
                      title="No manual corrections recorded"
                      description="Edits saved in the form on the left are logged here with old value, new value, actor, and reason."
                    />
                  ) : (
                    <ul className="divide-y divide-[#DFE6E2] max-h-[680px] overflow-y-auto">
                      {corrections.map((c) => (
                        <li key={c.id} className="px-5 py-3.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-[#0F172A]">{c.field_name}</span>
                            <span className="text-[#64748B] tabular-nums">{formatDateTime(c.created_at)}</span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono">
                            <span className="text-[#B91C1C] line-through">{c.old_value ?? 'null'}</span>
                            <span className="text-[#64748B]">→</span>
                            <span className="text-[#047857] font-medium">{c.new_value ?? 'null'}</span>
                          </div>
                          <p className="mt-1 text-[#475569]">
                            {c.reason ?? 'Manual edit'} · by {c.corrected_by} ({c.role})
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {rightTab === 'approvals' && (
                <div>
                  {approvalHistory.length === 0 ? (
                    <EmptyState
                      title="No approval events recorded"
                      description="Submit, approve, reject, or request changes above to record an auditable sign-off history."
                    />
                  ) : (
                    <ul className="divide-y divide-[#DFE6E2] max-h-[680px] overflow-y-auto">
                      {approvalHistory.map((h) => (
                        <li key={h.id} className="px-5 py-3.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-[#0F1C17]">
                              {approvalLabel(h.from_status)} → {approvalLabel(h.to_status)}
                            </span>
                            <span className="text-[#64748B] tabular-nums">{formatDateTime(h.created_at)}</span>
                          </div>
                          <p className="mt-1 text-[#475569]">
                            Action: <span className="font-mono">{h.action}</span> · by {h.actor} ({h.role})
                          </p>
                          {h.comment && (
                            <p className="mt-1 text-[#065F46] bg-[#ECFDF5] border border-[#D1FAE5] rounded px-2.5 py-1.5">
                              {h.comment}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      ) : null}
    </div>
  );
}
