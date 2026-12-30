import React, { useEffect, useState } from 'react';
import { Check, CheckCircle2, RefreshCw, RotateCcw, Send, XCircle } from 'lucide-react';
import { api } from '../api';
import { approvalLabel, categoryLabel, docCategoryLabel } from '../lib/format';
import type { ValidationIssue } from '../lib/types';
import { EmptyState, PageHeader, SeverityText, SkeletonRows, StatusText } from './ui';

interface ValidationViewProps {
  onOpenDocument: (id: string) => void;
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
  refreshToken: number;
}

export function ValidationView({ onOpenDocument, onNotify, refreshToken }: ValidationViewProps) {
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [severity, setSeverity] = useState('all');
  const [category, setCategory] = useState('all');
  const [approvalFilter, setApprovalFilter] = useState('all');
  const [resolved, setResolved] = useState<'all' | 'open' | 'resolved'>('open');
  const [approvalComment, setApprovalComment] = useState('');
  const [busyDocId, setBusyDocId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.listValidationIssues({
        severity,
        category,
        approval_status: approvalFilter,
        resolved,
      });
      setIssues(res.items);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load validation issues.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [severity, category, approvalFilter, resolved, refreshToken]);

  const toggleResolve = async (issue: ValidationIssue) => {
    try {
      await api.resolveIssue(issue.id, !issue.resolved);
      onNotify('success', !issue.resolved ? 'Issue resolved.' : 'Issue reopened.');
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update issue.');
    }
  };

  const handleQuickApproval = async (
    documentId: string,
    action: 'submit' | 'approve' | 'reject' | 'request_changes'
  ) => {
    setBusyDocId(documentId);
    try {
      const res = await api.transitionApproval(
        documentId,
        action,
        approvalComment.trim() || undefined
      );
      setApprovalComment('');
      onNotify('success', `Document approval set to ${approvalLabel(res.document.approval_status)}.`);
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update approval status.');
    } finally {
      setBusyDocId(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Validation Center"
        subtitle="Deterministic checks for math consistency, duplicates, missing fields, and inline document approval workflow controls."
        action={
          <button
            type="button"
            onClick={load}
            className="flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#475569] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        }
      />

      <div className="bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
        <div className="p-4 border-b border-[#DFE6E2] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#F4F7F5] rounded-lg">
            {(['open', 'resolved', 'all'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setResolved(r)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize whitespace-nowrap ${
                  resolved === r ? 'bg-white text-[#065F46] font-semibold shadow-xs' : 'text-[#556860] hover:text-[#0F1C17]'
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={approvalComment}
              onChange={(e) => setApprovalComment(e.target.value)}
              placeholder="Optional comment for inline approval…"
              aria-label="Approval action comment"
              className="px-3 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17] w-56"
            />

            <select
              aria-label="Filter by approval status"
              value={approvalFilter}
              onChange={(e) => setApprovalFilter(e.target.value)}
              className="px-3 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
            >
              <option value="all">All approvals</option>
              <option value="draft">Draft</option>
              <option value="pending_approval">Pending Approval</option>
              <option value="approved">Approved</option>
              <option value="changes_requested">Changes Requested</option>
              <option value="rejected">Rejected</option>
            </select>

            <select
              aria-label="Filter by severity"
              value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="px-3 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
            >
              <option value="all">All severities</option>
              <option value="error">Errors only</option>
              <option value="warning">Warnings only</option>
              <option value="info">Info</option>
            </select>

            <select
              aria-label="Filter by validation rule"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="px-3 py-1.5 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
            >
              <option value="all">All rules</option>
              <option value="total_mismatch">Total Mismatch</option>
              <option value="subtotal_mismatch">Subtotal Mismatch</option>
              <option value="line_item_mismatch">Line Item Error</option>
              <option value="duplicate_invoice">Duplicate Invoice</option>
              <option value="missing_field">Missing Field</option>
              <option value="invalid_numeric">Invalid Numeric</option>
              <option value="currency_mismatch">Currency Conflict</option>
              <option value="date_invalid">Invalid Date</option>
              <option value="low_confidence">Low Confidence</option>
              <option value="poor_image_quality">Image Quality</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto data-scroll">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#DFE6E2] text-xs font-medium text-[#556860] bg-[#F8FAF9]">
                <th className="px-5 py-2.5">Severity</th>
                <th className="px-4 py-2.5">Rule / Field</th>
                <th className="px-4 py-2.5">Document / Approval</th>
                <th className="px-4 py-2.5">Explanation</th>
                <th className="px-4 py-2.5">Expected vs Actual</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            {loading ? (
              <SkeletonRows rows={5} cols={6} />
            ) : issues.length === 0 ? (
              <tbody>
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      title="No validation issues match these filters"
                      description="Switch filters or upload documents to review deterministic validation checks."
                    />
                  </td>
                </tr>
              </tbody>
            ) : (
              <tbody className="divide-y divide-[#EDF1EF] text-xs">
                {issues.map((issue) => {
                  const status = issue.approval_status ?? 'draft';
                  const rowBusy = busyDocId === issue.document_id;
                  return (
                    <tr
                      key={issue.id}
                      className={`hover:bg-[#F6FBF8] transition-colors ${issue.resolved ? 'opacity-65' : ''}`}
                    >
                      <td className="px-5 py-3 whitespace-nowrap">
                        <SeverityText severity={issue.severity} />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-medium text-[#0F1C17]">{categoryLabel(issue.category)}</div>
                        <div className="font-mono text-[11px] text-[#556860]">{issue.field}</div>
                      </td>
                      <td className="px-4 py-3 min-w-[210px]">
                        <button
                          type="button"
                          onClick={() => onOpenDocument(issue.document_id)}
                          className="font-medium text-[#0F1C17] hover:text-[#047857] text-left truncate max-w-[230px] block"
                        >
                          {issue.filename ?? issue.document_id}
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <StatusText status={status} />
                          {issue.doc_category && (
                            <span className="text-[10.5px] font-mono text-[#556860]">
                              {docCategoryLabel(issue.doc_category)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[#334155] min-w-[240px] max-w-[360px]">
                        {issue.message}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums whitespace-nowrap">
                        <div className="text-[#047857]">Exp: {issue.expected_value ?? '—'}</div>
                        <div className="text-[#B91C1C]">Act: {issue.actual_value ?? 'null'}</div>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {(status === 'draft' || status === 'changes_requested' || status === 'rejected') && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={() => void handleQuickApproval(issue.document_id, 'submit')}
                              title="Submit document for approval"
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#065F46] bg-[#ECFDF5] border border-[#BFE8D5] rounded-md hover:bg-[#D1FAE5]"
                            >
                              <Send className="w-3 h-3" aria-hidden="true" />
                              Submit
                            </button>
                          )}
                          {status === 'pending_approval' && (
                            <>
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => void handleQuickApproval(issue.document_id, 'approve')}
                                title="Approve document"
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-white bg-[#059669] hover:bg-[#047857] rounded-md"
                              >
                                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => void handleQuickApproval(issue.document_id, 'request_changes')}
                                title="Request changes"
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] rounded-md hover:bg-[#FEF3C7]"
                              >
                                Changes
                              </button>
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => void handleQuickApproval(issue.document_id, 'reject')}
                                title="Reject document"
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-md hover:bg-[#FEE2E2]"
                              >
                                <XCircle className="w-3 h-3" aria-hidden="true" />
                                Reject
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => toggleResolve(issue)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#0F1C17] border border-[#DFE6E2] rounded-md hover:bg-[#F1F5F9]"
                          >
                            {issue.resolved ? (
                              <>
                                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                Reopen
                              </>
                            ) : (
                              <>
                                <Check className="w-3 h-3" aria-hidden="true" />
                                Resolve
                              </>
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
