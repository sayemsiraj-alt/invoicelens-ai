import React, { useEffect, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { api } from '../api';
import { formatDateTime, formatDuration } from '../lib/format';
import type { ProcessingJobRecord } from '../lib/types';
import { EmptyState, PageHeader, SkeletonRows, StatusText } from './ui';

interface QueueViewProps {
  onOpenDocument: (id: string) => void;
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
  refreshToken: number;
}

const NON_RETRYABLE_CODES = new Set([
  'CORRUPTED_PDF',
  'CORRUPTED_IMAGE',
  'CORRUPTED_SPREADSHEET',
  'CORRUPTED_CSV',
  'EMPTY_FILE',
  'EMPTY_PDF',
  'ENCRYPTED_PDF',
  'UNSUPPORTED_TYPE',
  'TRUNCATED_PDF',
]);

export function QueueView({ onOpenDocument, onNotify, refreshToken }: QueueViewProps) {
  const [jobs, setJobs] = useState<ProcessingJobRecord[]>([]);
  const [queueStats, setQueueStats] = useState({ pending: 0, active: 0 });
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);

  const load = async (silent = false) => {
    try {
      const res = await api.listJobs(filter);
      setJobs(res.items);
      setQueueStats(res.queue);
    } catch (err) {
      if (!silent) {
        onNotify('error', err instanceof Error ? err.message : 'Failed to load queue.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    void load(false);
  }, [filter, refreshToken]);

  useEffect(() => {
    const hasActive =
      queueStats.active > 0 ||
      queueStats.pending > 0 ||
      jobs.some((j) => j.status === 'running' || j.status === 'queued');
    if (!hasActive) return;
    const id = window.setInterval(() => {
      void load(true);
    }, 2500);
    return () => window.clearInterval(id);
  }, [queueStats.active, queueStats.pending, jobs, filter]);

  const handleRetry = async (job: ProcessingJobRecord) => {
    try {
      await api.reprocessDocument(job.document_id);
      onNotify('success', `Retry queued for "${job.filename ?? job.document_id}".`);
      void load(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Retry failed.');
    }
  };

  return (
    <div>
      <PageHeader
        title="Processing Queue"
        subtitle={`SQLite-backed async workers with restart recovery · ${queueStats.active} active · ${queueStats.pending} pending.`}
        action={
          <button
            type="button"
            onClick={() => void load()}
            className="flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#475569] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        }
      />

      <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="p-4 border-b border-[#E2E8F0] flex flex-wrap items-center gap-1 bg-white">
          <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg">
            {['all', 'running', 'queued', 'completed', 'failed'].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setFilter(s)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                  filter === s ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto data-scroll">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-xs font-medium text-[#64748B] bg-[#F8FAFC]">
                <th className="px-5 py-2.5">Document</th>
                <th className="px-4 py-2.5">Stage</th>
                <th className="px-4 py-2.5 w-44">Progress</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Attempts</th>
                <th className="px-4 py-2.5 text-right">Duration</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            {loading ? (
              <SkeletonRows rows={5} cols={7} />
            ) : jobs.length === 0 ? (
              <tbody>
                <tr>
                  <td colSpan={7}>
                    <EmptyState
                      title="No jobs found"
                      description="Uploaded documents create background processing jobs tracked here."
                    />
                  </td>
                </tr>
              </tbody>
            ) : (
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-[#F8FAFC] transition-colors">
                    <td className="px-5 py-3 min-w-[200px]">
                      <button
                        type="button"
                        onClick={() => onOpenDocument(job.document_id)}
                        className="font-medium text-[#0F172A] hover:text-[#1D4ED8] text-left truncate max-w-[260px] block"
                      >
                        {job.filename ?? job.document_id}
                      </button>
                      <div className="text-xs text-[#64748B] mt-0.5 tabular-nums">
                        {job.file_type?.toUpperCase() ?? 'FILE'} · {formatDateTime(job.created_at)}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#334155] max-w-[240px]">
                      <div className="truncate">{job.stage}</div>
                      {job.error_message && (
                        <div className="mt-1 text-[11px] text-[#B91C1C] line-clamp-2">
                          {job.error_message}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-[#E2E8F0] rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all ${
                              job.status === 'failed'
                                ? 'bg-[#DC2626]'
                                : job.status === 'completed'
                                  ? 'bg-[#15803D]'
                                  : 'bg-[#1D4ED8]'
                            }`}
                            style={{ width: `${Math.max(4, Math.min(100, job.progress))}%` }}
                          />
                        </div>
                        <span className="font-mono text-xs text-[#64748B] tabular-nums w-9 text-right">
                          {job.progress}%
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusText status={job.status} />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#475569] text-right tabular-nums whitespace-nowrap">
                      {job.attempts}/{job.max_attempts}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#64748B] text-right tabular-nums whitespace-nowrap">
                      {formatDuration(job.duration_ms)}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {job.error_code && NON_RETRYABLE_CODES.has(job.error_code) ? (
                        <span
                          className="text-[11px] font-medium text-[#64748B]"
                          title={`Non-retryable integrity/encryption error: ${job.error_code}`}
                        >
                          Re-upload required
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleRetry(job)}
                          aria-label={`Retry ${job.filename ?? job.document_id}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#475569] hover:text-[#1D4ED8] border border-[#E2E8F0] rounded-md hover:bg-[#EFF6FF] transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
