import React, { useMemo, useState } from 'react';
import { ArrowRight, Bell, CheckCircle2, Clock, Download, RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { DashboardSummary, DocumentRecord, NavPage } from '../lib/types';
import {
  categoryLabel,
  formatBytes,
  formatConfidence,
  formatCurrency,
  formatDateShort,
  formatDuration,
  statusLabel,
} from '../lib/format';
import { EmptyState } from './ui';

interface RuntimeMeta {
  databaseEngine?: string;
  extractionModel?: string;
  embeddingModel?: string;
  ocrRenderer?: string;
  ocrPageCap?: number;
  maxFileSizeMb?: number;
}

interface DashboardViewProps {
  summary: DashboardSummary | null;
  loading: boolean;
  error: string | null;
  runtimeMeta?: RuntimeMeta;
  onRefresh: () => void;
  onNavigate: (page: NavPage) => void;
  onOpenDocument: (id: string) => void;
  onNotify?: (kind: 'success' | 'error' | 'info', message: string) => void;
}

type DocFilter = 'all' | 'completed' | 'needs_review' | 'failed';
type ProfileTab = 'format' | 'latency';

const STATUS_META: Record<
  string,
  { color: string; desc: string; label: string; dotClass: string; textClass: string }
> = {
  completed: {
    color: '#059669',
    desc: 'All math & checks passed',
    label: 'Verified',
    dotClass: 'bg-[#10B981]',
    textClass: 'text-[#059669]',
  },
  needs_review: {
    color: '#D97706',
    desc: 'Math, duplicate, or QA flag',
    label: 'Needs Review',
    dotClass: 'bg-[#D97706]',
    textClass: 'text-[#B45309]',
  },
  failed: {
    color: '#DC2626',
    desc: 'Rejected or unreadable file',
    label: 'Failed',
    dotClass: 'bg-[#DC2626]',
    textClass: 'text-[#B91C1C]',
  },
  processing: {
    color: '#0D9488',
    desc: 'Active extraction pipeline',
    label: 'Processing',
    dotClass: 'bg-[#0D9488]',
    textClass: 'text-[#0F766E]',
  },
  queued: {
    color: '#64748B',
    desc: 'Waiting for worker slot',
    label: 'Queued',
    dotClass: 'bg-[#64748B]',
    textClass: 'text-[#475569]',
  },
  uploaded: {
    color: '#94A3B8',
    desc: 'Stored awaiting enqueue',
    label: 'Uploaded',
    dotClass: 'bg-[#94A3B8]',
    textClass: 'text-[#475569]',
  },
};

const FORMAT_RAMP = ['#047857', '#059669', '#10B981', '#34D399', '#6EE7B7'];

const FORMAT_DESCRIPTIONS: Record<string, string> = {
  PDF: 'Digital & scanned PDF invoices',
  XLSX: 'Multi-sheet Excel workbooks',
  XLS: 'Legacy Excel spreadsheets',
  CSV: 'RFC-4180 vendor ledgers',
  PNG: 'Direct receipt & invoice images',
  JPG: 'JPEG scans & mobile captures',
  JPEG: 'JPEG scans & mobile captures',
  TIFF: 'Multi-page TIFF archives',
};

function StatusDotText({ status }: { status: string }) {
  const meta = STATUS_META[status];
  if (!meta) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#556860] whitespace-nowrap">
        <span className="w-[7px] h-[7px] rounded-full bg-[#94A3B8] shrink-0" aria-hidden="true" />
        {statusLabel(status)}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-[12.5px] font-semibold whitespace-nowrap ${meta.textClass}`}
    >
      <span className={`w-[7px] h-[7px] rounded-full shrink-0 ${meta.dotClass}`} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

function buildDocumentMeta(doc: DocumentRecord): string {
  const parts: string[] = [];
  if (doc.invoice_number) {
    parts.push(doc.invoice_number);
  } else if (doc.sheet_count > 0) {
    parts.push(`${doc.sheet_count} sheet${doc.sheet_count === 1 ? '' : 's'}`);
  }
  parts.push(doc.file_type.toUpperCase());
  parts.push(formatBytes(doc.file_size));
  if (doc.error_code) {
    parts.push(doc.error_code);
  } else {
    const errCount = doc.validation_error_count ?? 0;
    const warnCount = doc.validation_warning_count ?? 0;
    if (errCount > 0) {
      parts.push(`${errCount} error${errCount === 1 ? '' : 's'}`);
    }
    if (warnCount > 0) {
      parts.push(`${warnCount} warn`);
    }
    if (errCount === 0 && warnCount === 0) {
      if (doc.extraction_method?.includes('ocr')) {
        parts.push('OCR');
      } else {
        parts.push(formatDateShort(doc.created_at));
      }
    }
  }
  return parts.join(' · ');
}

function shortMethodBadge(doc: DocumentRecord): string {
  const method = (doc.extraction_method || '').toLowerCase();
  if (doc.file_type === 'pdf') {
    return method.includes('ocr') ? 'OCR PDF' : 'DIGITAL';
  }
  if (['png', 'jpg', 'tiff'].includes(doc.file_type)) {
    return `${doc.file_type.toUpperCase()} OCR`;
  }
  return doc.file_type.toUpperCase();
}

export function DashboardView({
  summary,
  loading,
  error,
  runtimeMeta,
  onRefresh,
  onNavigate,
  onOpenDocument,
  onNotify,
}: DashboardViewProps) {
  const [profileTab, setProfileTab] = useState<ProfileTab>('format');
  const [docFilter, setDocFilter] = useState<DocFilter>('all');
  const [paymentBusyId, setPaymentBusyId] = useState<string | null>(null);

  const handlePaymentAction = async (
    documentId: string,
    action: 'mark_paid' | 'snooze'
  ) => {
    setPaymentBusyId(documentId);
    try {
      await api.updatePaymentStatus(documentId, action);
      onNotify?.(
        'success',
        action === 'mark_paid'
          ? 'Invoice marked paid and cleared from open AP balance.'
          : 'Due-date reminder snoozed for 7 days.'
      );
      onRefresh();
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : 'Failed to update payment status.');
    } finally {
      setPaymentBusyId(null);
    }
  };

  const recentDocs = summary?.recent_documents ?? [];

  const filterCounts = useMemo(
    () => ({
      all: recentDocs.length,
      completed: recentDocs.filter((d) => d.status === 'completed').length,
      needs_review: recentDocs.filter((d) => d.status === 'needs_review').length,
      failed: recentDocs.filter((d) => d.status === 'failed').length,
    }),
    [recentDocs]
  );

  const visibleDocs = useMemo(() => {
    if (docFilter === 'all') return recentDocs;
    return recentDocs.filter((d) => d.status === docFilter);
  }, [recentDocs, docFilter]);

  const sortedFormats = useMemo(() => {
    return [...(summary?.type_breakdown ?? [])].sort((a, b) => b.count - a.count);
  }, [summary?.type_breakdown]);

  const latencyDocs = useMemo(() => {
    return [...recentDocs]
      .filter((d) => typeof d.processing_time_ms === 'number' && d.processing_time_ms >= 0)
      .sort((a, b) => (b.processing_time_ms ?? 0) - (a.processing_time_ms ?? 0))
      .slice(0, 6);
  }, [recentDocs]);

  const maxLatencyMs = latencyDocs[0]?.processing_time_ms ?? 1;

  // Live SVG sparkline series derived strictly from real dashboard totals
  const formatSparkBars = useMemo(() => {
    if (sortedFormats.length === 0) return [];
    const maxCount = Math.max(...sortedFormats.map((f) => f.count), 1);
    const ramp = ['#D1FAE5', '#A7F3D0', '#6EE7B7', '#34D399', '#10B981', '#059669'];
    return sortedFormats.slice(0, 6).map((item, idx) => {
      const h = Math.max(6, Math.round((item.count / maxCount) * 24));
      return {
        key: item.file_type,
        height: h,
        fill: ramp[Math.max(0, ramp.length - sortedFormats.slice(0, 6).length + idx)] ?? '#059669',
      };
    });
  }, [sortedFormats]);

  const volumeSparkPath = useMemo(() => {
    const vals = [...recentDocs]
      .filter((d) => typeof d.total === 'number' && d.total > 0)
      .reverse()
      .map((d) => d.total as number);
    if (vals.length === 0) return null;
    if (vals.length === 1) {
      return { line: 'M2,18 L94,18', area: 'M2,18 L94,18 L94,29 L2,29 Z', endY: 18 };
    }
    let running = 0;
    const cumulative = vals.map((v) => {
      running += v;
      return running;
    });
    const maxV = Math.max(...cumulative, 1);
    const pts = cumulative.map((v, i) => {
      const x = 2 + (i / (cumulative.length - 1)) * 92;
      const y = 25 - (v / maxV) * 21;
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
    });
    const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
    const area = `${line} L${pts[pts.length - 1].x},29 L${pts[0].x},29 Z`;
    return { line, area, endY: pts[pts.length - 1].y };
  }, [recentDocs]);

  const donutSlices = useMemo(() => {
    const total = summary?.total_documents ?? 0;
    if (total <= 0) return [];
    const radius = 70;
    const circumference = 2 * Math.PI * radius;
    const raw = (summary?.status_breakdown ?? []).filter((item) => item.count > 0);
    const gap = raw.length > 1 ? 3 : 0;
    let offset = 0;
    return raw.map((item) => {
      const fraction = item.count / total;
      const segLength = fraction * circumference;
      const dash = Math.max(0, segLength - gap);
      const slice = {
        status: item.status,
        count: item.count,
        pct: fraction * 100,
        dash,
        circumference,
        offset,
        color: STATUS_META[item.status]?.color ?? '#059669',
        label: STATUS_META[item.status]?.label ?? statusLabel(item.status),
        desc: STATUS_META[item.status]?.desc ?? 'Pipeline status',
      };
      offset += segLength;
      return slice;
    });
  }, [summary]);

  const handleExportSummary = () => {
    if (!summary) return;
    const payload = {
      exported_at: new Date().toISOString(),
      ...summary,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `invoicelens-ai-dashboard-summary-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onNotify?.('success', 'Dashboard summary JSON exported.');
  };

  if (error) {
    return (
      <div className="bg-white border border-[#FECACA] rounded-[14px] p-6 text-sm text-[#B91C1C]">
        <p className="font-semibold">Unable to load dashboard summary</p>
        <p className="mt-1">{error}</p>
        <button
          type="button"
          onClick={onRefresh}
          className="mt-4 px-4 py-2 text-xs font-semibold bg-[#059669] text-white rounded-lg hover:bg-[#047857]"
        >
          Retry
        </button>
      </div>
    );
  }

  const totalDocs = summary?.total_documents ?? 0;
  const completedCount = summary?.completed_count ?? 0;
  const reviewCount = summary?.needs_review_count ?? 0;
  const failedCount = summary?.failed_count ?? 0;
  const parsedCount = completedCount + reviewCount;
  const openErrors = summary?.open_validation_errors ?? 0;
  const openWarnings = summary?.open_validation_warnings ?? 0;
  const openFlagsTotal = openErrors + openWarnings;
  const needsAttentionDocs = reviewCount + failedCount;
  const verificationRate = totalDocs > 0 ? (completedCount / totalDocs) * 100 : 0;
  const parsedPct = totalDocs > 0 ? (parsedCount / totalDocs) * 100 : 0;

  const segTotal = Math.max(completedCount + reviewCount + failedCount, 1);
  const okW = Math.round((completedCount / segTotal) * 92);
  const warnW = Math.round((reviewCount / segTotal) * 92);
  const errW = Math.max(0, 92 - okW - warnW);

  const errTotal = Math.max(openErrors + openWarnings, 1);
  const flagErrW = Math.round((openErrors / errTotal) * 92);
  const flagWarnW = Math.max(0, 92 - flagErrW);

  const dbShortLabel = runtimeMeta?.databaseEngine?.toLowerCase().includes('sqlite')
    ? 'SQLite WAL'
    : runtimeMeta?.databaseEngine || 'Live Store';

  return (
    <div className="space-y-4">
      {/* Dashboard Hero Header */}
      <section className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[24px] font-bold tracking-[-0.025em] text-[#0F1C17] leading-tight">
            Dashboard
          </h1>
          <p className="mt-0.5 text-[13px] text-[#556860]">
            Live financial ingestion, AI extraction confidence, validation exceptions, and cross-document reconciliation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12.5px] font-semibold text-[#2F4039] bg-white hover:bg-[#ECFDF5] hover:border-[#10B981] hover:text-[#065F46] border border-[#C8D3CD] rounded-lg transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportSummary}
            disabled={!summary}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12.5px] font-semibold text-[#2F4039] bg-white hover:bg-[#ECFDF5] hover:border-[#10B981] hover:text-[#065F46] border border-[#C8D3CD] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export Summary
          </button>
          <button
            type="button"
            onClick={() => onNavigate('cross-verify')}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12.5px] font-semibold text-[#2F4039] bg-white hover:bg-[#ECFDF5] hover:border-[#10B981] hover:text-[#065F46] border border-[#C8D3CD] rounded-lg transition-colors whitespace-nowrap"
          >
            Cross-Verify
          </button>
          <button
            type="button"
            onClick={() => onNavigate('validation')}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12.5px] font-semibold text-white bg-[#059669] hover:bg-[#047857] rounded-lg transition-colors whitespace-nowrap"
          >
            Review {openFlagsTotal} Flags
          </button>
        </div>
      </section>

      {/* Processing Pipeline Funnel Strip */}
      <section
        aria-label="Processing pipeline funnel"
        className="bg-white border border-[#DFE6E2] rounded-[14px] px-4 py-3.5 shadow-[0_1px_2px_rgba(6,42,32,0.04)] flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4"
      >
        <div className="grid grid-cols-2 sm:grid-cols-5 items-center gap-2 flex-1 min-w-0">
          {[
            { label: 'Ingested', value: totalDocs, sub: totalDocs > 0 ? '100%' : '0%', highlight: false },
            { label: 'Parsed / OCR', value: parsedCount, sub: `${parsedPct.toFixed(1)}%`, highlight: false },
            { label: 'Validated', value: parsedCount, sub: `${parsedPct.toFixed(1)}%`, highlight: false },
            { label: 'Verified', value: completedCount, sub: `${verificationRate.toFixed(1)}%`, highlight: true },
            {
              label: 'Reconciled',
              value: summary?.total_verifications ?? 0,
              sub: 'reports',
              highlight: true,
            },
          ].map((stage, idx) => (
            <div key={stage.label} className="flex items-center gap-2 min-w-0">
              {idx > 0 && (
                <span className="hidden sm:inline text-[#C8D3CD] text-sm shrink-0 select-none" aria-hidden="true">
                  →
                </span>
              )}
              <div
                className={`flex-1 min-w-0 px-3 py-2.5 rounded-[9px] border ${
                  stage.highlight
                    ? 'bg-[#ECFDF5] border-[#D1FAE5]'
                    : 'bg-[#F8FAF9] border-[#DFE6E2]'
                }`}
              >
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[#556860] truncate">
                  {stage.label}
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-1.5">
                  <span
                    className={`font-mono text-[18px] font-semibold tabular-nums ${
                      stage.highlight ? 'text-[#065F46]' : 'text-[#0F1C17]'
                    }`}
                  >
                    {loading && !summary ? '—' : stage.value.toLocaleString()}
                  </span>
                  <span className="font-mono text-[11px] text-[#556860] shrink-0">{stage.sub}</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="xl:border-l xl:border-[#DFE6E2] xl:pl-5 pt-3 xl:pt-0 border-t xl:border-t-0 border-[#DFE6E2] text-[12px] text-[#556860] leading-[1.6] xl:min-w-[260px] shrink-0">
          <div className="font-semibold text-[#0F1C17]">Pipeline safeguards active</div>
          <div>
            OCR:{' '}
            <code className="font-mono text-[11px] text-[#065F46] bg-[#ECFDF5] px-1.5 py-0.5 rounded">
              {runtimeMeta?.ocrRenderer
                ? runtimeMeta.ocrRenderer.replace('0.0', '0').split('+').slice(0, 2).join('+').trim() + ' + Gemini'
                : 'Vision OCR'}
            </code>
            {runtimeMeta?.ocrPageCap ? (
              <>
                {' '}
                (up to{' '}
                <code className="font-mono text-[11px] text-[#065F46] bg-[#ECFDF5] px-1.5 py-0.5 rounded">
                  {runtimeMeta.ocrPageCap}p/job · 15p batches
                </code>
                )
              </>
            ) : null}
          </div>
          <div>
            Upload:{' '}
            <code className="font-mono text-[11px] text-[#065F46] bg-[#ECFDF5] px-1.5 py-0.5 rounded">
              {runtimeMeta?.maxFileSizeMb ?? 100} MB
            </code>{' '}
            max · Avg:{' '}
            <code className="font-mono text-[11px] text-[#065F46] bg-[#ECFDF5] px-1.5 py-0.5 rounded">
              {summary?.avg_processing_ms !== null && summary?.avg_processing_ms !== undefined
                ? formatDuration(summary.avg_processing_ms)
                : '—'}
            </code>
          </div>
        </div>
      </section>

      {/* 4 Elevated KPI Cards with Live Inline SVG Sparklines */}
      <section aria-label="Key metrics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {loading && !summary ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="bg-white border border-[#DFE6E2] rounded-[14px] p-5 h-[138px] animate-pulse"
            >
              <div className="h-3.5 w-24 bg-[#D1FAE5]/70 rounded" />
              <div className="h-8 w-28 bg-[#D1FAE5]/60 rounded mt-4" />
              <div className="h-3 w-36 bg-[#ECFDF5] rounded mt-4" />
            </div>
          ))
        ) : (
          <>
            {/* Card 1: Total Documents */}
            <article className="bg-white border border-[#DFE6E2] hover:border-[#C8D3CD] rounded-[14px] px-5 py-[18px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] flex flex-col justify-between gap-3 transition-colors">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[#556860]">Total Documents</span>
                <span className="font-mono text-[11px] font-semibold text-[#047857] whitespace-nowrap">
                  {sortedFormats.length} format{sortedFormats.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="font-display text-[29px] font-bold tracking-[-0.03em] text-[#0F1C17] leading-[1.1] tabular-nums">
                {totalDocs.toLocaleString()}
              </div>
              <div className="flex items-end justify-between gap-3">
                <span className="text-[12px] text-[#556860] leading-[1.35]">
                  {(summary?.total_pages_processed ?? 0).toLocaleString()} pages or sheets indexed
                  <br />
                  {(summary?.embedded_document_count ?? 0).toLocaleString()} semantic embeddings ready
                </span>
                <svg className="w-24 h-[30px] shrink-0" viewBox="0 0 96 30" aria-hidden="true">
                  {formatSparkBars.map((bar, i) => {
                    const step = 92 / Math.max(formatSparkBars.length, 1);
                    const w = Math.min(14, step - 3);
                    const x = 2 + i * step;
                    return (
                      <rect
                        key={bar.key}
                        x={x}
                        y={28 - bar.height}
                        width={w}
                        height={bar.height}
                        rx="2"
                        fill={bar.fill}
                      />
                    );
                  })}
                </svg>
              </div>
            </article>

            {/* Card 2: Extracted Volume */}
            <article
              className="border border-[#BFE8D5] hover:border-[#6EE7B7] rounded-[14px] px-5 py-[18px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] flex flex-col justify-between gap-3 transition-colors"
              style={{
                background: 'linear-gradient(155deg, #FFFFFF 45%, #ECFDF5 100%)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[#556860]">Extracted Volume</span>
                <span className="font-mono text-[11px] font-semibold text-[#047857] whitespace-nowrap">
                  {summary?.primary_currency || '—'}
                </span>
              </div>
              <div className="font-display text-[29px] font-bold tracking-[-0.03em] text-[#0F1C17] leading-[1.1] tabular-nums">
                {formatCurrency(summary?.total_extracted_value ?? 0, summary?.primary_currency)}
              </div>
              <div className="flex items-end justify-between gap-3">
                <span className="text-[12px] text-[#556860] leading-[1.35]">
                  {(() => {
                    const secondary = (summary?.currency_totals ?? []).filter(
                      (c) => c.currency !== (summary?.primary_currency ?? '')
                    );
                    if (secondary.length > 0) {
                      return (
                        <>
                          +{' '}
                          {secondary
                            .map((s) => formatCurrency(s.total, s.currency === 'UNSPECIFIED' ? null : s.currency))
                            .join(', ')}{' '}
                          ({secondary.reduce((acc, s) => acc + s.count, 0)} docs)
                        </>
                      );
                    }
                    return (
                      <>
                        Across {sortedFormats.map((f) => f.file_type.toUpperCase()).join(', ') || 'all formats'}
                      </>
                    );
                  })()}
                  <br />
                  {(summary?.total_verifications ?? 0).toLocaleString()} saved reconciliations
                </span>
                {volumeSparkPath && (
                  <svg className="w-24 h-[30px] shrink-0" viewBox="0 0 96 30" aria-hidden="true">
                    <defs>
                      <linearGradient id="invoicelensVolumeArea" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#10B981" stopOpacity="0.32" />
                        <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <path d={volumeSparkPath.area} fill="url(#invoicelensVolumeArea)" />
                    <path
                      d={volumeSparkPath.line}
                      fill="none"
                      stroke="#059669"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle cx="94" cy={volumeSparkPath.endY} r="2.6" fill="#047857" />
                  </svg>
                )}
              </div>
            </article>

            {/* Card 3: Verification Rate */}
            <article className="bg-white border border-[#DFE6E2] hover:border-[#C8D3CD] rounded-[14px] px-5 py-[18px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] flex flex-col justify-between gap-3 transition-colors">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[#556860]">Verification Rate</span>
                <span className="font-mono text-[11px] font-semibold text-[#047857] whitespace-nowrap">
                  {summary?.avg_processing_ms !== null && summary?.avg_processing_ms !== undefined
                    ? `${formatDuration(summary.avg_processing_ms)} avg`
                    : '—'}
                </span>
              </div>
              <div className="font-display text-[29px] font-bold tracking-[-0.03em] text-[#0F1C17] leading-[1.1] tabular-nums">
                {verificationRate.toFixed(1)}%
              </div>
              <div className="flex items-end justify-between gap-3">
                <span className="text-[12px] text-[#556860] leading-[1.35]">
                  {completedCount} of {totalDocs} verified cleanly
                  <br />
                  {(summary?.total_corrections ?? 0).toLocaleString()} manual correction
                  {summary?.total_corrections === 1 ? '' : 's'} logged
                </span>
                <svg className="w-24 h-[30px] shrink-0" viewBox="0 0 96 30" aria-hidden="true">
                  {okW > 0 && <rect x="2" y="13" width={Math.max(okW - 2, 2)} height="9" rx="3" fill="#059669" />}
                  {warnW > 0 && (
                    <rect
                      x={2 + okW}
                      y="13"
                      width={Math.max(warnW - 2, 2)}
                      height="9"
                      rx="3"
                      fill="#D97706"
                    />
                  )}
                  {errW > 0 && (
                    <rect
                      x={2 + okW + warnW}
                      y="13"
                      width={Math.max(errW, 2)}
                      height="9"
                      rx="3"
                      fill="#DC2626"
                    />
                  )}
                </svg>
              </div>
            </article>

            {/* Card 4: Needs Attention */}
            <article className="bg-white border border-[#DFE6E2] hover:border-[#C8D3CD] rounded-[14px] px-5 py-[18px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] flex flex-col justify-between gap-3 transition-colors">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[#556860]">Needs Attention</span>
                <span className="font-mono text-[11px] font-semibold text-[#B45309] whitespace-nowrap">
                  {openFlagsTotal} open flag{openFlagsTotal === 1 ? '' : 's'}
                </span>
              </div>
              <div className="font-display text-[29px] font-bold tracking-[-0.03em] text-[#0F1C17] leading-[1.1] tabular-nums">
                {needsAttentionDocs} doc{needsAttentionDocs === 1 ? '' : 's'}
              </div>
              <div className="flex items-end justify-between gap-3">
                <span className="text-[12px] text-[#556860] leading-[1.35]">
                  {reviewCount} needs review · {failedCount} failed
                  <br />
                  {openErrors} error{openErrors === 1 ? '' : 's'} · {openWarnings} warning
                  {openWarnings === 1 ? '' : 's'}
                </span>
                <svg className="w-24 h-[30px] shrink-0" viewBox="0 0 96 30" aria-hidden="true">
                  {openFlagsTotal > 0 ? (
                    <>
                      {flagErrW > 0 && (
                        <rect
                          x="2"
                          y="13"
                          width={Math.max(flagErrW - 2, 2)}
                          height="9"
                          rx="3"
                          fill="#DC2626"
                        />
                      )}
                      {flagWarnW > 0 && (
                        <rect
                          x={2 + flagErrW}
                          y="13"
                          width={Math.max(flagWarnW, 2)}
                          height="9"
                          rx="3"
                          fill="#D97706"
                        />
                      )}
                    </>
                  ) : (
                    <rect x="2" y="13" width="92" height="9" rx="3" fill="#D1FAE5" />
                  )}
                </svg>
              </div>
            </article>
          </>
        )}
      </section>

      {/* Asymmetric Analytics Row: Status Composition Donut + Format Mix / Latency Bars */}
      <section className="grid grid-cols-1 xl:grid-cols-[5fr_7fr] gap-4 items-stretch">
        {/* Status Composition Donut */}
        <article className="bg-white border border-[#DFE6E2] rounded-[14px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#DFE6E2] flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[15px] font-bold tracking-[-0.015em] text-[#0F1C17]">
                Status Composition
              </h2>
              <p className="text-[12px] text-[#556860] mt-0.5">
                Distribution across all {totalDocs.toLocaleString()} stored documents
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('queue')}
              className="font-mono text-[11px] font-medium text-[#047857] hover:underline whitespace-nowrap shrink-0"
            >
              {dbShortLabel} · Queue →
            </button>
          </div>
          <div className="p-5 flex-1 flex items-center">
            {donutSlices.length === 0 ? (
              <EmptyState
                title="No processing data yet"
                description="Upload documents to populate status breakdowns."
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-[186px_minmax(0,1fr)] gap-6 items-center w-full">
                <div className="relative w-[186px] h-[186px] mx-auto">
                  <svg viewBox="0 0 186 186" width="186" height="186" aria-label="Document status donut chart">
                    <circle cx="93" cy="93" r="70" fill="none" stroke="#EDF2EF" strokeWidth="22" />
                    {donutSlices.map((slice) => (
                      <circle
                        key={slice.status}
                        cx="93"
                        cy="93"
                        r="70"
                        fill="none"
                        stroke={slice.color}
                        strokeWidth="22"
                        strokeDasharray={`${slice.dash.toFixed(2)} ${slice.circumference.toFixed(2)}`}
                        strokeDashoffset={(-slice.offset).toFixed(2)}
                        transform="rotate(-90 93 93)"
                      />
                    ))}
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    <strong className="font-display text-[30px] font-bold text-[#0F1C17] leading-none tabular-nums">
                      {totalDocs}
                    </strong>
                    <span className="text-[11.5px] text-[#556860] mt-1">
                      document{totalDocs === 1 ? '' : 's'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-3.5">
                  {donutSlices.map((slice) => (
                    <div key={slice.status} className="grid grid-cols-[10px_minmax(0,1fr)_auto] gap-2.5 items-center">
                      <span
                        className="w-2.5 h-2.5 rounded-[3px] shrink-0"
                        style={{ backgroundColor: slice.color }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[#0F1C17] truncate">
                          {slice.label}
                        </div>
                        <div className="text-[11.5px] text-[#556860] truncate">{slice.desc}</div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <strong className="block text-[14px] text-[#0F1C17] leading-tight">
                          {slice.count}
                        </strong>
                        <span className="text-[11px] text-[#556860]">{slice.pct.toFixed(1)}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </article>

        {/* Format Mix & Processing Profile */}
        <article className="bg-white border border-[#DFE6E2] rounded-[14px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#DFE6E2] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[15px] font-bold tracking-[-0.015em] text-[#0F1C17]">
                Format Mix &amp; Processing Profile
              </h2>
              <p className="text-[12px] text-[#556860] mt-0.5">
                {profileTab === 'format'
                  ? 'Live distribution across supported document types'
                  : 'Measured processing duration from recent documents'}
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <div
                role="tablist"
                aria-label="Chart view toggle"
                className="inline-flex bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg p-[3px] gap-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={profileTab === 'format'}
                  onClick={() => setProfileTab('format')}
                  className={`px-2.5 py-1 text-[12px] rounded-md whitespace-nowrap transition-colors ${
                    profileTab === 'format'
                      ? 'bg-[#ECFDF5] text-[#065F46] font-semibold'
                      : 'text-[#556860] font-medium hover:text-[#0F1C17]'
                  }`}
                >
                  By Format
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={profileTab === 'latency'}
                  onClick={() => setProfileTab('latency')}
                  className={`px-2.5 py-1 text-[12px] rounded-md whitespace-nowrap transition-colors ${
                    profileTab === 'latency'
                      ? 'bg-[#ECFDF5] text-[#065F46] font-semibold'
                      : 'text-[#556860] font-medium hover:text-[#0F1C17]'
                  }`}
                >
                  Latency
                </button>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('upload')}
                className="hidden sm:inline text-[12px] font-semibold text-[#047857] hover:underline whitespace-nowrap"
              >
                Upload batch
              </button>
            </div>
          </div>

          <div className="p-5 flex-1 flex flex-col justify-between gap-4">
            {profileTab === 'format' ? (
              sortedFormats.length === 0 ? (
                <EmptyState
                  title="No documents uploaded"
                  description="Supported formats include PDF, JPG, PNG, TIFF, XLSX, XLS, and CSV."
                  actionLabel="Upload Documents"
                  onAction={() => onNavigate('upload')}
                />
              ) : (
                <>
                  <div className="space-y-3.5 flex-1 flex flex-col justify-center">
                    {sortedFormats.map((item, idx) => {
                      const upper = item.file_type.toUpperCase();
                      const pct = totalDocs > 0 ? (item.count / totalDocs) * 100 : 0;
                      const barColor = FORMAT_RAMP[idx % FORMAT_RAMP.length];
                      return (
                        <div key={item.file_type} className="space-y-1.5">
                          <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                            <span className="font-semibold text-[#0F1C17] flex items-center gap-2 min-w-0">
                              <code className="font-mono text-[11px] text-[#065F46] bg-[#ECFDF5] border border-[#D1FAE5] px-1.5 py-0.5 rounded shrink-0">
                                {upper}
                              </code>
                              <span className="truncate">
                                {FORMAT_DESCRIPTIONS[upper] ?? `${upper} business documents`}
                              </span>
                            </span>
                            <span className="font-mono text-[12px] text-[#2F4039] tabular-nums whitespace-nowrap shrink-0">
                              {item.count} doc{item.count === 1 ? '' : 's'} · {pct.toFixed(1)}%
                            </span>
                          </div>
                          <div className="h-[11px] bg-[#EDF2EF] rounded-[5px] overflow-hidden">
                            <div
                              className="h-full rounded-[5px] transition-all duration-300"
                              style={{ width: `${Math.max(pct, 3)}%`, backgroundColor: barColor }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="pt-3 border-t border-[#EDF1EF] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#556860] font-mono">
                    <span>{sortedFormats.length} active formats · {totalDocs} total indexed</span>
                    <span>
                      Avg latency:{' '}
                      <strong className="text-[#065F46]">
                        {summary?.avg_processing_ms !== null && summary?.avg_processing_ms !== undefined
                          ? formatDuration(summary.avg_processing_ms)
                          : '—'}
                      </strong>
                    </span>
                  </div>
                </>
              )
            ) : latencyDocs.length === 0 ? (
              <EmptyState
                title="No latency timings recorded"
                description="Process a document to inspect measured extraction duration."
              />
            ) : (
              <div className="space-y-4">
                {latencyDocs.map((doc, idx) => {
                  const ms = doc.processing_time_ms ?? 0;
                  const widthPct = maxLatencyMs > 0 ? Math.max((ms / maxLatencyMs) * 100, 4) : 4;
                  const barColor = FORMAT_RAMP[idx % FORMAT_RAMP.length];
                  return (
                    <div key={doc.id} className="space-y-1.5">
                      <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                        <button
                          type="button"
                          onClick={() => onOpenDocument(doc.id)}
                          className="font-semibold text-[#0F1C17] hover:text-[#047857] flex items-center gap-2 min-w-0 text-left transition-colors"
                        >
                          <code className="font-mono text-[10.5px] text-[#065F46] bg-[#ECFDF5] border border-[#D1FAE5] px-1.5 py-0.5 rounded shrink-0">
                            {shortMethodBadge(doc)}
                          </code>
                          <span className="truncate">{doc.original_name}</span>
                        </button>
                        <span className="font-mono text-[12px] text-[#2F4039] tabular-nums whitespace-nowrap shrink-0">
                          {formatDuration(ms)}
                        </span>
                      </div>
                      <div className="h-[10px] bg-[#EDF2EF] rounded-[5px] overflow-hidden">
                        <div
                          className="h-full rounded-[5px] transition-all duration-300"
                          style={{ width: `${widthPct}%`, backgroundColor: barColor }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </article>
      </section>

      {/* Bottom Workspace Grid: Equal-height Recent Documents Table + Open Validation Flags Rail */}
      <section className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-4 items-stretch">
        {/* Recent Documents (5 spacious columns — zero clipping at 1440px) */}
        <article className="bg-white border border-[#DFE6E2] rounded-[14px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-[#DFE6E2] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[15px] font-bold tracking-[-0.015em] text-[#0F1C17]">
                Recent Documents
              </h2>
              <p className="text-[12px] text-[#556860] mt-0.5">
                Showing {visibleDocs.length} of {recentDocs.length} recent records ({totalDocs} total)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                role="group"
                aria-label="Filter recent documents"
                className="inline-flex bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg p-[3px] gap-0.5"
              >
                {(
                  [
                    { key: 'all', label: `All (${filterCounts.all})` },
                    { key: 'completed', label: `Verified (${filterCounts.completed})` },
                    { key: 'needs_review', label: `Review (${filterCounts.needs_review})` },
                    { key: 'failed', label: `Failed (${filterCounts.failed})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setDocFilter(tab.key)}
                    className={`px-2.5 py-1 text-[11.5px] rounded-md whitespace-nowrap transition-colors ${
                      docFilter === tab.key
                        ? 'bg-[#ECFDF5] text-[#065F46] font-semibold'
                        : 'text-[#556860] font-medium hover:text-[#0F1C17]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => onNavigate('documents')}
                className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#047857] hover:underline whitespace-nowrap"
              >
                All documents
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {recentDocs.length === 0 ? (
            <EmptyState
              title="No documents yet"
              description="Upload PDF invoices, scanned receipts, Excel sheets, or CSV files to begin automated extraction."
              actionLabel="Upload Documents"
              onAction={() => onNavigate('upload')}
            />
          ) : visibleDocs.length === 0 ? (
            <EmptyState
              title="No matching documents in recent view"
              description="Switch the filter above or view all documents in the repository."
              actionLabel="Show All Recent"
              onAction={() => setDocFilter('all')}
            />
          ) : (
            <div className="flex-1 flex flex-col">
              <div className="overflow-x-auto data-scroll flex-1">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead>
                    <tr className="bg-[#F8FAF9] border-b border-[#DFE6E2] text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[#556860]">
                      <th className="px-4 py-2.5">Document</th>
                      <th className="px-3 py-2.5 text-right whitespace-nowrap">Total</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">Status</th>
                      <th className="px-3 py-2.5 text-right whitespace-nowrap">Conf.</th>
                      <th className="px-4 py-2.5 text-right whitespace-nowrap">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EDF1EF]">
                    {visibleDocs.map((doc) => (
                      <tr key={doc.id} className="hover:bg-[#F6FBF8] transition-colors">
                        <td className="px-4 py-3.5 min-w-[220px]">
                          <button
                            type="button"
                            onClick={() => onOpenDocument(doc.id)}
                            className="font-semibold text-[#0F1C17] hover:text-[#047857] text-left transition-colors text-[13px] block truncate max-w-[360px]"
                          >
                            {doc.original_name}
                          </button>
                          <div className="font-mono text-[11px] text-[#556860] mt-0.5 truncate max-w-[400px]">
                            {buildDocumentMeta(doc)}
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono tabular-nums text-[#0F1C17] whitespace-nowrap">
                          {formatCurrency(doc.total, doc.currency)}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap">
                          <StatusDotText status={doc.status} />
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono tabular-nums text-[#2F4039] whitespace-nowrap">
                          {formatConfidence(doc.overall_confidence)}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[#2F4039] whitespace-nowrap">
                          {formatDuration(doc.processing_time_ms)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-auto px-5 py-3 border-t border-[#DFE6E2] bg-[#F8FAF9] flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#556860]">
                <span className="font-mono tabular-nums">
                  {visibleDocs.length} shown · {totalDocs} total in repository
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('documents')}
                  className="inline-flex items-center gap-1 font-semibold text-[#047857] hover:underline whitespace-nowrap"
                >
                  Open full document repository
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </article>

        {/* Right Rail: Open Validation Flags + Saved Reconciliations */}
        <article className="bg-white border border-[#DFE6E2] rounded-[14px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-[#DFE6E2] flex items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-[15px] font-bold tracking-[-0.015em] text-[#0F1C17]">
                Open Validation Flags
              </h2>
              <p className="text-[12px] text-[#556860] mt-0.5">
                {openErrors} error{openErrors === 1 ? '' : 's'} · {openWarnings} warning
                {openWarnings === 1 ? '' : 's'} across {reviewCount} review doc
                {reviewCount === 1 ? '' : 's'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('validation')}
              className="inline-flex items-center h-[30px] px-2.5 text-[11.5px] font-semibold text-[#2F4039] bg-white hover:bg-[#ECFDF5] hover:border-[#10B981] hover:text-[#065F46] border border-[#C8D3CD] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Review all
            </button>
          </div>

          {!summary || summary.recent_issues.length === 0 ? (
            <EmptyState
              title="No open discrepancies"
              description="All extracted invoices currently pass deterministic financial checks."
            />
          ) : (
            <ul className="divide-y divide-[#EDF1EF] flex-1 max-h-[540px] overflow-y-auto data-scroll">
              {summary.recent_issues.map((issue) => (
                <li key={issue.id} className="px-[18px] py-3 hover:bg-[#F6FBF8] transition-colors">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    {issue.severity === 'error' ? (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.04em] text-[#B91C1C]">
                        <span aria-hidden="true">●</span> Error
                      </span>
                    ) : issue.severity === 'warning' ? (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.04em] text-[#B45309]">
                        <span aria-hidden="true">▲</span> Warning
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.04em] text-[#556860]">
                        <span aria-hidden="true">●</span> Info
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-[#556860] truncate">
                      {categoryLabel(issue.category)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenDocument(issue.document_id)}
                    className="text-[12.5px] font-semibold text-[#0F1C17] hover:text-[#047857] text-left truncate block w-full transition-colors"
                  >
                    {issue.filename ?? issue.document_id}
                  </button>
                  <p className="mt-0.5 text-[12px] text-[#556860] leading-[1.45] line-clamp-2">
                    {issue.message}
                  </p>
                  {(issue.expected_value || issue.actual_value) && (
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px]">
                      {issue.expected_value && (
                        <span className="text-[#047857]">Exp: {issue.expected_value}</span>
                      )}
                      {issue.actual_value && (
                        <span className={issue.severity === 'error' ? 'text-[#B91C1C]' : 'text-[#B45309]'}>
                          Act: {issue.actual_value}
                        </span>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <button
            type="button"
            onClick={() => onNavigate('cross-verify')}
            className="w-full px-[18px] py-3.5 border-t border-[#DFE6E2] bg-[#ECFDF5] hover:bg-[#D1FAE5]/70 transition-colors flex items-center justify-between gap-3 text-left"
          >
            <div className="min-w-0">
              <strong className="block text-[12.5px] text-[#062A20]">
                {(summary?.total_verifications ?? 0).toLocaleString()} Saved Reconciliation
                {summary?.total_verifications === 1 ? '' : 's'}
              </strong>
              <span className="block text-[11.5px] text-[#047857] truncate">
                Compare PDF↔PDF &amp; PDF↔Excel ledgers
              </span>
            </div>
            <span className="font-mono text-[12px] font-bold text-[#065F46] whitespace-nowrap shrink-0">
              View →
            </span>
          </button>
        </article>
      </section>

      {/* AP Intelligence Row: Top Supplier Spend Breakdown & Payables Aging / Due-Date Reminders */}
      {summary?.ap_summary && (
        <section
          aria-label="Supplier spend and due-date reminders"
          className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch"
        >
          {/* Left: Top Supplier Spend Breakdown */}
          <article className="bg-white border border-[#DFE6E2] rounded-[14px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#DFE6E2] flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-[15px] font-bold tracking-[-0.015em] text-[#0F1C17]">
                  Supplier Spend Breakdown
                </h2>
                <p className="text-[12px] text-[#556860] mt-0.5">
                  Extracted vendor volume (excludes POs &amp; delivery notes) · Open unpaid:{' '}
                  <strong className="font-mono text-[#065F46]">
                    {(summary.ap_summary.unpaid_by_currency && summary.ap_summary.unpaid_by_currency.length > 0
                      ? summary.ap_summary.unpaid_by_currency
                      : [{ currency: summary.ap_summary.primary_currency ?? summary.primary_currency, total: summary.ap_summary.total_unpaid, count: 0 }]
                    )
                      .map((entry) =>
                        formatCurrency(entry.total, entry.currency === 'UNSPECIFIED' ? null : entry.currency)
                      )
                      .join(' + ')}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('documents')}
                className="text-[12px] font-semibold text-[#047857] hover:underline whitespace-nowrap"
              >
                View ledger →
              </button>
            </div>

            <div className="p-5 flex-1 flex flex-col justify-between gap-4">
              {summary.ap_summary.supplier_spend.length === 0 ? (
                <EmptyState
                  title="No supplier spend recorded yet"
                  description="Processed invoices with supplier names and totals populate vendor spend automatically."
                />
              ) : (
                <div className="space-y-3.5">
                  {summary.ap_summary.supplier_spend.slice(0, 6).map((vendor, idx) => {
                    const maxSpend = Math.max(summary.ap_summary!.supplier_spend[0]?.total_spend ?? 1, 1);
                    const pct = Math.max((vendor.total_spend / maxSpend) * 100, 4);
                    const barColor = FORMAT_RAMP[idx % FORMAT_RAMP.length];
                    return (
                      <div key={`${vendor.supplier_name}::${vendor.currency}`} className="space-y-1.5">
                        <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                          <button
                            type="button"
                            onClick={() => onOpenDocument(vendor.document_ids[0])}
                            className="font-semibold text-[#0F1C17] hover:text-[#047857] truncate text-left"
                          >
                            {vendor.supplier_name}
                          </button>
                          <span className="font-mono text-[12px] text-[#2F4039] tabular-nums whitespace-nowrap shrink-0">
                            {formatCurrency(vendor.total_spend, vendor.currency)} · {vendor.invoice_count} inv
                            {vendor.unpaid_spend > 0
                              ? ` (${formatCurrency(vendor.unpaid_spend, vendor.currency)} due)`
                              : ' (paid)'}
                          </span>
                        </div>
                        <div className="h-[10px] bg-[#EDF2EF] rounded-[5px] overflow-hidden">
                          <div
                            className="h-full rounded-[5px] transition-all duration-300"
                            style={{ width: `${pct}%`, backgroundColor: barColor }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </article>

          {/* Right: Payables Aging & Due-Date Reminders */}
          <article className="bg-white border border-[#DFE6E2] rounded-[14px] shadow-[0_1px_2px_rgba(6,42,32,0.04)] overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#DFE6E2] flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-[15px] font-bold tracking-[-0.015em] text-[#0F1C17] flex items-center gap-1.5">
                  <Bell className="w-4 h-4 text-[#059669]" aria-hidden="true" />
                  Payables Aging &amp; Due-Date Reminders
                </h2>
                <p className="text-[12px] text-[#556860] mt-0.5">
                  Overdue balance:{' '}
                  <strong
                    className={`font-mono ${
                      summary.ap_summary.total_overdue > 0 ? 'text-[#B91C1C]' : 'text-[#065F46]'
                    }`}
                  >
                    {(summary.ap_summary.overdue_by_currency && summary.ap_summary.overdue_by_currency.length > 0
                      ? summary.ap_summary.overdue_by_currency
                      : [{
                          currency: summary.ap_summary.primary_currency ?? summary.primary_currency,
                          total: summary.ap_summary.total_overdue,
                          count: 0,
                        }]
                    )
                      .map((entry) =>
                        formatCurrency(entry.total, entry.currency === 'UNSPECIFIED' ? null : entry.currency)
                      )
                      .join(' + ')}
                  </strong>{' '}
                  · Reference date {summary.ap_summary.reference_date}
                </p>
              </div>
            </div>

            <div className="p-5 flex-1 flex flex-col gap-4">
              {/* 4 Aging Bucket Tiles */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {summary.ap_summary.aging_buckets
                  .filter((b) => b.bucket !== 'no_due_date')
                  .map((b) => {
                    const bucketCurr = b.amounts_by_currency ?? [];
                    const formattedBucket =
                      bucketCurr.length > 1
                        ? bucketCurr
                            .map((c) => formatCurrency(c.total, c.currency === 'UNSPECIFIED' ? null : c.currency))
                            .join(' + ')
                        : formatCurrency(
                            bucketCurr[0]?.total ?? b.total_amount,
                            bucketCurr[0]?.currency && bucketCurr[0].currency !== 'UNSPECIFIED'
                              ? bucketCurr[0].currency
                              : summary.ap_summary?.primary_currency ?? summary.primary_currency
                          );
                    return (
                      <div
                        key={b.bucket}
                        className={`rounded-lg border px-3 py-2 ${
                          b.bucket === 'days_60_plus' && b.count > 0
                            ? 'bg-[#FEF2F2] border-[#FECACA]'
                            : (b.bucket === 'days_1_30' || b.bucket === 'days_31_60') && b.count > 0
                              ? 'bg-[#FFFBEB] border-[#FDE68A]'
                              : 'bg-[#F8FAF9] border-[#DFE6E2]'
                        }`}
                      >
                        <div className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[#556860]">
                          {b.label}
                        </div>
                        <div className="mt-0.5 font-mono text-[13px] font-bold text-[#0F1C17] tabular-nums">
                          {formattedBucket}
                        </div>
                        <div className="font-mono text-[10.5px] text-[#556860] tabular-nums">
                          {b.count} invoice{b.count === 1 ? '' : 's'}
                        </div>
                      </div>
                    );
                  })}
              </div>

              {/* Actionable Reminders */}
              {summary.ap_summary.due_reminders.length === 0 ? (
                <EmptyState
                  title="No pending invoice due dates"
                  description="Invoices with extracted or edited due dates appear here for payment tracking."
                />
              ) : (
                <ul className="divide-y divide-[#EDF1EF] border border-[#DFE6E2] rounded-xl max-h-[280px] overflow-y-auto data-scroll">
                  {summary.ap_summary.due_reminders.slice(0, 8).map((rem) => {
                    const busy = paymentBusyId === rem.document_id;
                    return (
                      <li
                        key={rem.document_id}
                        className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-[#F6FBF8]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onOpenDocument(rem.document_id)}
                              className="font-semibold text-[#0F1C17] hover:text-[#047857] truncate"
                            >
                              {rem.supplier_name ?? rem.filename}
                            </button>
                            {rem.is_snoozed && (
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569]">
                                Snoozed until {rem.snoozed_until}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-[#556860] tabular-nums">
                            {rem.invoice_number ?? rem.filename} · Due {rem.due_date} ·{' '}
                            <span className={rem.days_overdue > 0 ? 'text-[#B91C1C] font-semibold' : 'text-[#047857]'}>
                              {rem.days_overdue > 0
                                ? `${rem.days_overdue}d overdue`
                                : rem.days_overdue === 0
                                  ? 'Due today'
                                  : `In ${Math.abs(rem.days_overdue)}d`}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono font-semibold text-[#0F1C17] tabular-nums">
                            {formatCurrency(rem.total, rem.currency)}
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handlePaymentAction(rem.document_id, 'snooze')}
                            title="Snooze reminder for 7 days"
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#475569] bg-white hover:bg-[#F1F5F9] border border-[#DFE6E2] rounded-md disabled:opacity-50"
                          >
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            Snooze +7d
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handlePaymentAction(rem.document_id, 'mark_paid')}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-white bg-[#059669] hover:bg-[#047857] rounded-md disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            Mark Paid
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </article>
        </section>
      )}
    </div>
  );
}
