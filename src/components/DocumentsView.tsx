import React, { useEffect, useState } from 'react';
import { Download, FileCheck2, Loader2, RefreshCw, RotateCcw, Search, Trash2 } from 'lucide-react';
import { api } from '../api';
import {
  docCategoryLabel,
  formatBytes,
  formatConfidence,
  formatCurrency,
  formatDateShort,
  formatDateTime,
  formatDuration,
} from '../lib/format';
import type { AccountingExportFormat, DocumentRecord, ExportLogRecord, NavPage } from '../lib/types';
import { EmptyState, PageHeader, SkeletonRows, StatusText } from './ui';

interface DocumentsViewProps {
  onOpenDocument: (id: string) => void;
  onNavigate: (page: NavPage) => void;
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
  refreshToken: number;
}

const STATUS_TABS = [
  { id: 'all', label: 'All' },
  { id: 'completed', label: 'Verified' },
  { id: 'needs_review', label: 'Needs Review' },
  { id: 'processing', label: 'Processing' },
  { id: 'failed', label: 'Failed' },
];

export function DocumentsView({
  onOpenDocument,
  onNavigate,
  onNotify,
  refreshToken,
}: DocumentsViewProps) {
  const [items, setItems] = useState<DocumentRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('all');
  const [fileType, setFileType] = useState('all');
  const [approvalStatus, setApprovalStatus] = useState('all');
  const [docCategory, setDocCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [offset, setOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exportBusy, setExportBusy] = useState<AccountingExportFormat | null>(null);
  const [exportHistory, setExportHistory] = useState<ExportLogRecord[]>([]);
  const [showExportHistory, setShowExportHistory] = useState(false);
  const pageSize = 20;

  const load = async () => {
    setLoading(true);
    try {
      const [res, expRes] = await Promise.all([
        api.listDocuments({
          status,
          file_type: fileType,
          approval_status: approvalStatus,
          doc_category: docCategory,
          search,
          sort_by: sortBy,
          sort_dir: sortDir,
          limit: pageSize,
          offset,
        }),
        api.listExportHistory(),
      ]);
      setItems(res.items);
      setTotal(res.total);
      setExportHistory(expRes.items);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load documents.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [status, fileType, approvalStatus, docCategory, sortBy, sortDir, offset, refreshToken]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const allOnPageSelected = items.length > 0 && items.every((d) => selectedIds.includes(d.id));
  const toggleSelectAllPage = () => {
    if (allOnPageSelected) {
      const pageIds = new Set(items.map((d) => d.id));
      setSelectedIds((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...items.map((d) => d.id)])));
    }
  };

  const handleBatchAccountingExport = async (format: AccountingExportFormat) => {
    const targetIds = selectedIds.length > 0 ? selectedIds : items.filter((d) => d.status !== 'failed').map((d) => d.id);
    if (targetIds.length === 0) {
      onNotify('error', 'Select at least one processed document to export.');
      return;
    }
    setExportBusy(format);
    try {
      const res = await api.downloadAccountingExport(format, targetIds);
      onNotify('success', `Exported ${res.filename} (${targetIds.length} document${targetIds.length === 1 ? '' : 's'}).`);
      const expRes = await api.listExportHistory();
      setExportHistory(expRes.items);
      setShowExportHistory(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Accounting export failed.');
    } finally {
      setExportBusy(null);
    }
  };

  const handleRetry = async (doc: DocumentRecord) => {
    try {
      await api.reprocessDocument(doc.id);
      onNotify('success', `Re-queued "${doc.original_name}" for processing.`);
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to retry document.');
    }
  };

  const handleDelete = async (doc: DocumentRecord) => {
    try {
      await api.deleteDocument(doc.id);
      setSelectedIds((prev) => prev.filter((id) => id !== doc.id));
      onNotify('success', `Deleted "${doc.original_name}".`);
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to delete document.');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="All Documents"
        subtitle={`${total.toLocaleString()} document${total === 1 ? '' : 's'} stored with extracted text, approval state, and accounting voucher exports.`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowExportHistory((v) => !v)}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#2F4039] bg-white hover:bg-[#ECFDF5] border border-[#DFE6E2] rounded-lg whitespace-nowrap"
            >
              <FileCheck2 className="w-3.5 h-3.5 text-[#059669]" aria-hidden="true" />
              Export History ({exportHistory.length})
            </button>
            <button
              type="button"
              onClick={load}
              className="flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#475569] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </button>
          </div>
        }
      />

      {/* Accounting Batch Export Strip */}
      <div className="bg-white border border-[#DFE6E2] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[#556860]">
          {selectedIds.length > 0 ? (
            <span>
              <strong className="text-[#065F46]">{selectedIds.length}</strong> document
              {selectedIds.length === 1 ? '' : 's'} selected for batch accounting export
            </span>
          ) : (
            <span>Select checkboxes below to export specific documents, or export all visible processed docs:</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'tally_xml', label: 'Export Tally XML' },
              { id: 'quickbooks_csv', label: 'Export QuickBooks CSV' },
              { id: 'journal_xlsx', label: 'Export Journal XLSX' },
              { id: 'journal_csv', label: 'Export Journal CSV' },
            ] as const
          ).map((fmt) => (
            <button
              key={fmt.id}
              type="button"
              disabled={exportBusy !== null || items.length === 0}
              onClick={() => void handleBatchAccountingExport(fmt.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#065F46] bg-[#ECFDF5] hover:bg-[#D1FAE5] border border-[#BFE8D5] rounded-lg disabled:opacity-40 whitespace-nowrap"
            >
              {exportBusy === fmt.id ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {fmt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Filter Toolbar & Table */}
      <div className="bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
        <div className="p-4 border-b border-[#DFE6E2] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F7F5] rounded-lg w-fit">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setOffset(0);
                  setStatus(tab.id);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  status === tab.id
                    ? 'bg-white text-[#065F46] font-semibold shadow-xs'
                    : 'text-[#556860] hover:text-[#0F1C17]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setOffset(0);
                void load();
              }}
              className="relative flex-1 sm:flex-initial"
            >
              <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter filename, invoice, vendor…"
                aria-label="Filter documents"
                className="pl-9 pr-3 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg w-full sm:w-48 text-[#0F1C17] placeholder:text-[#64748B]"
              />
            </form>

            <select
              aria-label="Filter by document category"
              value={docCategory}
              onChange={(e) => {
                setOffset(0);
                setDocCategory(e.target.value);
              }}
              className="px-2.5 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
            >
              <option value="all">All categories</option>
              <option value="invoice">Invoices</option>
              <option value="purchase_order">Purchase Orders</option>
              <option value="delivery_note">Delivery Notes / GRN</option>
              <option value="spreadsheet">Ledger Sheets</option>
              <option value="other">Other</option>
            </select>

            <select
              aria-label="Filter by approval status"
              value={approvalStatus}
              onChange={(e) => {
                setOffset(0);
                setApprovalStatus(e.target.value);
              }}
              className="px-2.5 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
            >
              <option value="all">All approvals</option>
              <option value="draft">Draft</option>
              <option value="pending_approval">Pending Approval</option>
              <option value="approved">Approved</option>
              <option value="changes_requested">Changes Requested</option>
              <option value="rejected">Rejected</option>
            </select>

            <select
              aria-label="Filter by format"
              value={fileType}
              onChange={(e) => {
                setOffset(0);
                setFileType(e.target.value);
              }}
              className="px-2.5 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
            >
              <option value="all">All formats</option>
              <option value="pdf">PDF</option>
              <option value="jpg">JPG</option>
              <option value="png">PNG</option>
              <option value="tiff">TIFF</option>
              <option value="xlsx">XLSX</option>
              <option value="xls">XLS</option>
              <option value="csv">CSV</option>
            </select>

            <select
              aria-label="Sort documents"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [col, dir] = e.target.value.split(':');
                setSortBy(col);
                setSortDir(dir === 'asc' ? 'asc' : 'desc');
              }}
              className="px-2.5 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
            >
              <option value="created_at:desc">Newest first</option>
              <option value="created_at:asc">Oldest first</option>
              <option value="total:desc">Highest total</option>
              <option value="original_name:asc">Name A–Z</option>
              <option value="file_size:desc">Largest file</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto data-scroll">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#DFE6E2] text-xs font-medium text-[#556860] bg-[#F8FAF9]">
                <th className="pl-4 pr-2 py-2.5 w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all documents on page"
                    checked={allOnPageSelected}
                    onChange={toggleSelectAllPage}
                    className="rounded border-[#CBD5E1]"
                  />
                </th>
                <th className="px-3 py-2.5">Document</th>
                <th className="px-4 py-2.5">Supplier</th>
                <th className="px-4 py-2.5">Invoice #</th>
                <th className="px-4 py-2.5 text-right">Total</th>
                <th className="px-4 py-2.5">Status / Approval</th>
                <th className="px-4 py-2.5 text-right">Conf.</th>
                <th className="px-4 py-2.5 text-right">Duration</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            {loading ? (
              <SkeletonRows rows={6} cols={9} />
            ) : items.length === 0 ? (
              <tbody>
                <tr>
                  <td colSpan={9}>
                    <EmptyState
                      title="No matching documents"
                      description="Try clearing filters or upload a new document batch."
                      actionLabel="Upload Documents"
                      onAction={() => onNavigate('upload')}
                    />
                  </td>
                </tr>
              </tbody>
            ) : (
              <tbody className="divide-y divide-[#EDF1EF] text-sm">
                {items.map((doc) => (
                  <tr key={doc.id} className="hover:bg-[#F6FBF8] transition-colors">
                    <td className="pl-4 pr-2 py-3 align-top">
                      <input
                        type="checkbox"
                        aria-label={`Select ${doc.original_name}`}
                        checked={selectedIds.includes(doc.id)}
                        onChange={() => toggleSelect(doc.id)}
                        className="rounded border-[#CBD5E1] mt-1"
                      />
                    </td>
                    <td className="px-3 py-3 min-w-[220px]">
                      <button
                        type="button"
                        onClick={() => onOpenDocument(doc.id)}
                        className="font-medium text-[#0F1C17] hover:text-[#047857] text-left truncate max-w-[250px] block"
                      >
                        {doc.original_name}
                      </button>
                      <div className="text-xs text-[#556860] mt-0.5 tabular-nums">
                        {docCategoryLabel(doc.doc_category)} · {doc.file_type.toUpperCase()} ·{' '}
                        {formatBytes(doc.file_size)}
                        {doc.page_count > 0 ? ` · ${doc.page_count}p` : ''} ·{' '}
                        {formatDateShort(doc.created_at)}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#334155] max-w-[170px] truncate">
                      {doc.supplier_name ?? '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#334155] whitespace-nowrap">
                      {doc.invoice_number ?? '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#0F1C17] text-right tabular-nums whitespace-nowrap">
                      {formatCurrency(doc.total, doc.currency)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="space-y-1">
                        <StatusText status={doc.status} />
                        <div>
                          <StatusText status={doc.approval_status ?? 'draft'} />
                        </div>
                        {(doc.validation_error_count ?? 0) > 0 && (
                          <div className="text-[11px] text-[#B91C1C] tabular-nums">
                            {doc.validation_error_count} error{doc.validation_error_count === 1 ? '' : 's'}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#475569] text-right tabular-nums whitespace-nowrap">
                      {formatConfidence(doc.overall_confidence)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#64748B] text-right tabular-nums whitespace-nowrap">
                      {formatDuration(doc.processing_time_ms)}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleRetry(doc)}
                          aria-label={`Reprocess ${doc.original_name}`}
                          title="Reprocess"
                          className="p-1.5 text-[#64748B] hover:text-[#047857] rounded hover:bg-[#ECFDF5]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void api.downloadDocumentFile(doc.id, doc.original_name).catch((err) => {
                              onNotify('error', err instanceof Error ? err.message : 'Download failed.');
                            });
                          }}
                          aria-label={`Download ${doc.original_name}`}
                          title="Download source file"
                          className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded hover:bg-[#F1F5F9]"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(doc)}
                          aria-label={`Delete ${doc.original_name}`}
                          title="Delete"
                          className="p-1.5 text-[#64748B] hover:text-[#B91C1C] rounded hover:bg-[#FEF2F2]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>

        {/* Pagination */}
        {total > pageSize && (
          <div className="px-5 py-3 border-t border-[#DFE6E2] flex items-center justify-between text-xs text-[#64748B]">
            <span className="tabular-nums">
              Showing {offset + 1}–{Math.min(offset + pageSize, total)} of {total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - pageSize))}
                className="px-3 py-1.5 border border-[#DFE6E2] rounded-md hover:bg-[#F8FAF9] disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={offset + pageSize >= total}
                onClick={() => setOffset(offset + pageSize)}
                className="px-3 py-1.5 border border-[#DFE6E2] rounded-md hover:bg-[#F8FAF9] disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Accounting Export History Panel */}
      {showExportHistory && (
        <section className="bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DFE6E2] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#0F1C17]">
              Accounting Export History ({exportHistory.length})
            </h2>
            <button
              type="button"
              onClick={() => setShowExportHistory(false)}
              className="text-xs text-[#556860] hover:text-[#0F1C17]"
            >
              Hide
            </button>
          </div>
          {exportHistory.length === 0 ? (
            <EmptyState
              title="No accounting exports generated yet"
              description="Use the Tally XML, QuickBooks CSV, or Journal XLSX/CSV buttons above to generate and log exports."
            />
          ) : (
            <div className="overflow-x-auto data-scroll">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                    <th className="px-5 py-2.5 font-medium">Format</th>
                    <th className="px-4 py-2.5 font-medium">Filename</th>
                    <th className="px-4 py-2.5 font-medium text-right">Docs</th>
                    <th className="px-4 py-2.5 font-medium">Exported By</th>
                    <th className="px-4 py-2.5 font-medium">Created</th>
                    <th className="px-5 py-2.5 font-medium text-right">Download</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1EF]">
                  {exportHistory.map((log) => (
                    <tr key={log.id} className="hover:bg-[#F6FBF8]">
                      <td className="px-5 py-2.5 font-mono text-[#065F46] font-semibold uppercase">
                        {log.format.replace('_', ' ')}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#0F1C17]">{log.filename}</td>
                      <td className="px-4 py-2.5 font-mono text-right tabular-nums">{log.document_count}</td>
                      <td className="px-4 py-2.5 text-[#556860]">
                        {log.exported_by} ({log.role})
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#556860] tabular-nums">
                        {formatDateTime(log.created_at)}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void api.downloadExportLog(log.id, log.filename)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#047857] bg-[#ECFDF5] border border-[#BFE8D5] rounded-md hover:bg-[#D1FAE5]"
                        >
                          <Download className="w-3 h-3" aria-hidden="true" />
                          Re-download
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
