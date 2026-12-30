import React, { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { api } from '../api';
import { approvalLabel, formatDateTime, formatDuration } from '../lib/format';
import type {
  ApprovalHistoryRecord,
  AuditLogRecord,
  CorrectionHistoryRecord,
  ExportLogRecord,
  ProcessingJobRecord,
} from '../lib/types';
import { EmptyState, PageHeader, StatusText } from './ui';

interface HistoryViewProps {
  onOpenDocument: (id: string) => void;
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
  refreshToken: number;
}

export function HistoryView({ onOpenDocument, onNotify, refreshToken }: HistoryViewProps) {
  const [tab, setTab] = useState<'audit' | 'corrections' | 'approvals' | 'exports' | 'jobs'>('audit');
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [corrections, setCorrections] = useState<CorrectionHistoryRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalHistoryRecord[]>([]);
  const [exportLogs, setExportLogs] = useState<ExportLogRecord[]>([]);
  const [jobs, setJobs] = useState<ProcessingJobRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getHistory();
      setAuditLogs(res.audit_logs);
      setCorrections(res.corrections);
      setApprovals(res.approval_history ?? []);
      setExportLogs(res.export_logs ?? []);
      setJobs(res.jobs);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load history.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshToken]);

  return (
    <div>
      <PageHeader
        title="Processing History"
        subtitle="Immutable audit logs, manual corrections, approval sign-offs, accounting export history, and worker runs."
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
        <div className="p-4 border-b border-[#DFE6E2]">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F7F5] rounded-lg w-fit">
            {[
              { id: 'audit', label: `Audit Logs (${auditLogs.length})` },
              { id: 'corrections', label: `Manual Corrections (${corrections.length})` },
              { id: 'approvals', label: `Approvals (${approvals.length})` },
              { id: 'exports', label: `Accounting Exports (${exportLogs.length})` },
              { id: 'jobs', label: `Job Runs (${jobs.length})` },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as typeof tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  tab === item.id ? 'bg-white text-[#065F46] font-semibold shadow-xs' : 'text-[#556860]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto data-scroll">
          {tab === 'audit' &&
            (auditLogs.length === 0 ? (
              <EmptyState title="No audit events yet" description="Uploads, validations, edits, and comparisons are logged automatically." />
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                    <th className="px-5 py-2.5 font-medium">Timestamp</th>
                    <th className="px-4 py-2.5 font-medium">Event</th>
                    <th className="px-4 py-2.5 font-medium">Actor / Role</th>
                    <th className="px-4 py-2.5 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1EF]">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[#F6FBF8]">
                      <td className="px-5 py-3 font-mono text-[#64748B] whitespace-nowrap tabular-nums">
                        {formatDateTime(log.created_at)}
                      </td>
                      <td className="px-4 py-3 font-mono font-medium text-[#0F1C17] whitespace-nowrap">
                        {log.action}
                      </td>
                      <td className="px-4 py-3 text-[#334155] whitespace-nowrap">
                        {log.actor} · {log.role}
                      </td>
                      <td className="px-4 py-3 font-mono text-[#64748B] max-w-[420px] truncate">
                        {JSON.stringify(log.details)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'corrections' &&
            (corrections.length === 0 ? (
              <EmptyState
                title="No manual corrections recorded"
                description="Edit any extracted field in Extraction Results to generate an auditable correction record."
              />
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                    <th className="px-5 py-2.5 font-medium">Timestamp</th>
                    <th className="px-4 py-2.5 font-medium">Document</th>
                    <th className="px-4 py-2.5 font-medium">Field</th>
                    <th className="px-4 py-2.5 font-medium">Change</th>
                    <th className="px-4 py-2.5 font-medium">Reason / Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1EF]">
                  {corrections.map((c) => (
                    <tr key={c.id} className="hover:bg-[#F6FBF8]">
                      <td className="px-5 py-3 font-mono text-[#64748B] whitespace-nowrap tabular-nums">
                        {formatDateTime(c.created_at)}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onOpenDocument(c.document_id)}
                          className="font-medium text-[#0F1C17] hover:text-[#047857] text-left"
                        >
                          {c.filename ?? c.document_id}
                        </button>
                      </td>
                      <td className="px-4 py-3 font-mono text-[#334155] whitespace-nowrap">{c.field_name}</td>
                      <td className="px-4 py-3 font-mono whitespace-nowrap">
                        <span className="text-[#B91C1C] line-through">{c.old_value ?? 'null'}</span>
                        <span className="mx-1.5 text-[#64748B]">→</span>
                        <span className="text-[#047857] font-medium">{c.new_value ?? 'null'}</span>
                      </td>
                      <td className="px-4 py-3 text-[#475569]">
                        {c.reason ?? '—'} · {c.corrected_by}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'approvals' &&
            (approvals.length === 0 ? (
              <EmptyState
                title="No approval transitions recorded"
                description="Submit, approve, reject, or reopen documents in Validation Center or Extraction Results."
              />
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                    <th className="px-5 py-2.5 font-medium">Timestamp</th>
                    <th className="px-4 py-2.5 font-medium">Document</th>
                    <th className="px-4 py-2.5 font-medium">Transition</th>
                    <th className="px-4 py-2.5 font-medium">Actor</th>
                    <th className="px-4 py-2.5 font-medium">Comment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1EF]">
                  {approvals.map((a) => (
                    <tr key={a.id} className="hover:bg-[#F6FBF8]">
                      <td className="px-5 py-3 font-mono text-[#64748B] whitespace-nowrap tabular-nums">
                        {formatDateTime(a.created_at)}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onOpenDocument(a.document_id)}
                          className="font-medium text-[#0F1C17] hover:text-[#047857] text-left"
                        >
                          {a.filename ?? a.document_id}
                        </button>
                      </td>
                      <td className="px-4 py-3 font-mono text-[#0F1C17] whitespace-nowrap">
                        {approvalLabel(a.from_status)} → {approvalLabel(a.to_status)}
                      </td>
                      <td className="px-4 py-3 text-[#475569] whitespace-nowrap">
                        {a.actor} ({a.role})
                      </td>
                      <td className="px-4 py-3 text-[#475569]">{a.comment ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'exports' &&
            (exportLogs.length === 0 ? (
              <EmptyState
                title="No accounting exports logged"
                description="Generate Tally XML, QuickBooks CSV, or Journal XLSX/CSV exports from All Documents or Extraction Results."
              />
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                    <th className="px-5 py-2.5 font-medium">Timestamp</th>
                    <th className="px-4 py-2.5 font-medium">Format</th>
                    <th className="px-4 py-2.5 font-medium">Filename</th>
                    <th className="px-4 py-2.5 font-medium text-right">Docs</th>
                    <th className="px-4 py-2.5 font-medium">Exported By</th>
                    <th className="px-5 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1EF]">
                  {exportLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[#F6FBF8]">
                      <td className="px-5 py-3 font-mono text-[#64748B] whitespace-nowrap tabular-nums">
                        {formatDateTime(log.created_at)}
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-[#065F46] uppercase">
                        {log.format.replace('_', ' ')}
                      </td>
                      <td className="px-4 py-3 font-mono text-[#0F1C17]">{log.filename}</td>
                      <td className="px-4 py-3 font-mono text-right tabular-nums">{log.document_count}</td>
                      <td className="px-4 py-3 text-[#475569]">
                        {log.exported_by} ({log.role})
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => void api.downloadExportLog(log.id, log.filename)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#047857] bg-[#ECFDF5] border border-[#BFE8D5] rounded-md hover:bg-[#D1FAE5]"
                        >
                          <Download className="w-3 h-3" aria-hidden="true" />
                          Download
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'jobs' &&
            (jobs.length === 0 ? (
              <EmptyState title="No jobs executed" description="Background worker runs appear here." />
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                    <th className="px-5 py-2.5 font-medium">Started</th>
                    <th className="px-4 py-2.5 font-medium">Document</th>
                    <th className="px-4 py-2.5 font-medium">Stage</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium text-right">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1EF]">
                  {jobs.map((j) => (
                    <tr key={j.id} className="hover:bg-[#F6FBF8]">
                      <td className="px-5 py-3 font-mono text-[#64748B] whitespace-nowrap tabular-nums">
                        {formatDateTime(j.started_at ?? j.created_at)}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onOpenDocument(j.document_id)}
                          className="font-medium text-[#0F1C17] hover:text-[#047857] text-left"
                        >
                          {j.filename ?? j.document_id}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-[#334155]">
                        <div>{j.stage}</div>
                        {j.error_message && (
                          <div className="text-[#B91C1C] mt-0.5 truncate max-w-[300px]">{j.error_message}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusText status={j.status} />
                      </td>
                      <td className="px-4 py-3 font-mono text-[#64748B] text-right tabular-nums whitespace-nowrap">
                        {formatDuration(j.duration_ms)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
        </div>
      </div>
    </div>
  );
}
