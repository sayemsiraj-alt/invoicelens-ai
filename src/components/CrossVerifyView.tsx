import React, { useEffect, useState } from 'react';
import { Download, GitCompareArrows, Loader2 } from 'lucide-react';
import { api } from '../api';
import { csvEscape, docCategoryLabel, formatCurrency, formatDateTime } from '../lib/format';
import type { CrossVerificationRecord, DocumentCategory, DocumentRecord } from '../lib/types';
import { EmptyState, PageHeader, StatusText } from './ui';

interface CrossVerifyViewProps {
  onOpenDocument: (id: string) => void;
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
  refreshToken: number;
}

export function CrossVerifyView({ onOpenDocument, onNotify, refreshToken }: CrossVerifyViewProps) {
  const [mode, setMode] = useState<'pdf_vs_pdf' | 'pdf_vs_spreadsheet' | 'three_way_match'>('pdf_vs_pdf');
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [history, setHistory] = useState<CrossVerificationRecord[]>([]);
  const [activeReport, setActiveReport] = useState<CrossVerificationRecord | null>(null);
  const [leftId, setLeftId] = useState('');
  const [rightId, setRightId] = useState('');
  const [sheetId, setSheetId] = useState('');
  const [poId, setPoId] = useState('');
  const [grnId, setGrnId] = useState('');
  const [invId, setInvId] = useState('');
  const [running, setRunning] = useState(false);

  const invoiceDocs = docs.filter(
    (d) =>
      (d.file_type === 'pdf' || d.file_type === 'jpg' || d.file_type === 'png' || d.file_type === 'tiff') &&
      d.status !== 'failed'
  );
  const sheetDocs = docs.filter(
    (d) => (d.file_type === 'xlsx' || d.file_type === 'xls' || d.file_type === 'csv') && d.status !== 'failed'
  );

  const sortPreferred = (list: DocumentRecord[], preferredCategory: DocumentCategory) =>
    [...list].sort((a, b) => {
      const aMatch = a.doc_category === preferredCategory ? 0 : 1;
      const bMatch = b.doc_category === preferredCategory ? 0 : 1;
      return aMatch - bMatch;
    });

  useEffect(() => {
    void Promise.all([api.listDocuments({ limit: 150 }), api.listCrossVerifications()]).then(
      ([dRes, hRes]) => {
        setDocs(dRes.items);
        setHistory(hRes.items);
        if (!activeReport && hRes.items.length > 0) {
          setActiveReport(hRes.items[0]);
        }
        const invs = dRes.items.filter(
          (d) =>
            (d.file_type === 'pdf' || d.file_type === 'jpg' || d.file_type === 'png' || d.file_type === 'tiff') &&
            d.status !== 'failed'
        );
        const sheets = dRes.items.filter(
          (d) => (d.file_type === 'xlsx' || d.file_type === 'xls' || d.file_type === 'csv') && d.status !== 'failed'
        );
        if (!leftId && invs[0]) setLeftId(invs[0].id);
        if (!rightId && invs[1]) setRightId(invs[1].id);
        if (!sheetId && sheets[0]) setSheetId(sheets[0].id);

        const defaultPo =
          invs.find((d) => d.doc_category === 'purchase_order') ?? invs[0];
        const defaultGrn =
          invs.find((d) => d.doc_category === 'delivery_note') ?? invs[1] ?? invs[0];
        const defaultInv =
          invs.find((d) => d.doc_category === 'invoice' && d.po_number) ??
          invs.find((d) => d.doc_category === 'invoice') ??
          invs[2] ??
          invs[0];

        if (!poId && defaultPo) setPoId(defaultPo.id);
        if (!grnId && defaultGrn) setGrnId(defaultGrn.id);
        if (!invId && defaultInv) setInvId(defaultInv.id);
      }
    );
  }, [refreshToken]);

  const handleTagDoc = async (docId: string, cat: DocumentCategory) => {
    if (!docId) return;
    try {
      const res = await api.setDocumentCategory(docId, cat);
      setDocs((prev) =>
        prev.map((d) => (d.id === docId ? { ...d, doc_category: res.document.doc_category } : d))
      );
      onNotify('success', `Tagged "${res.document.original_name}" as ${docCategoryLabel(cat)}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update category.');
    }
  };

  const handleRun = async () => {
    setRunning(true);
    try {
      let report: CrossVerificationRecord;
      if (mode === 'pdf_vs_pdf') {
        if (!leftId || !rightId) {
          onNotify('error', 'Select two documents to compare.');
          setRunning(false);
          return;
        }
        report = await api.comparePdfVsPdf(leftId, rightId);
      } else if (mode === 'pdf_vs_spreadsheet') {
        if (!sheetId) {
          onNotify('error', 'Select a spreadsheet (XLSX, XLS, or CSV) to reconcile.');
          setRunning(false);
          return;
        }
        report = await api.comparePdfVsSpreadsheet(sheetId);
      } else {
        if (!poId || !grnId || !invId) {
          onNotify('error', 'Select Purchase Order, Delivery Note/GRN, and Invoice documents.');
          setRunning(false);
          return;
        }
        report = await api.compareThreeWay(poId, grnId, invId);
      }
      setActiveReport(report);
      setHistory((prev) => [report, ...prev]);
      onNotify(
        report.summary_status === 'matched' ? 'success' : 'info',
        `Comparison complete: ${report.match_count} matched, ${report.mismatch_count} mismatches, ${report.missing_count} missing.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Cross verification failed.');
    } finally {
      setRunning(false);
    }
  };

  const exportReportCsv = (report: CrossVerificationRecord) => {
    const lines: string[] = [];
    if (report.mode === 'pdf_vs_pdf') {
      lines.push('Field,Primary Value,Comparison Value,Status,Delta,Notes');
      for (const r of report.field_comparisons) {
        lines.push(
          [r.label, r.left_value, r.right_value, r.status, r.delta, r.notes].map(csvEscape).join(',')
        );
      }
    } else if (report.mode === 'three_way_match' && report.three_way_summary) {
      lines.push('Section,Item/Field,PO Value,Delivery/GRN Value,Invoice Value,Delta,Status,Notes');
      for (const r of report.three_way_summary.field_rows) {
        lines.push(
          ['Header', r.label, r.po_value, r.grn_value, r.invoice_value, r.delta, r.status, r.notes]
            .map(csvEscape)
            .join(',')
        );
      }
      for (const l of report.three_way_summary.line_item_rows) {
        lines.push(
          [
            'Line Item',
            l.description,
            `${l.po_qty ?? '—'} @ ${l.po_unit_price ?? '—'}`,
            l.grn_qty ?? '—',
            `${l.invoice_qty ?? '—'} @ ${l.invoice_unit_price ?? '—'}`,
            l.invoice_amount !== null && l.po_amount !== null ? (l.invoice_amount - l.po_amount).toFixed(2) : '',
            l.status,
            l.notes,
          ]
            .map(csvEscape)
            .join(',')
        );
      }
    } else {
      lines.push('Invoice Number,Supplier,PDF File,Sheet Row,PDF Total,Sheet Total,Delta,Status,Mismatched Fields');
      for (const m of report.record_matches) {
        lines.push(
          [
            m.invoice_number,
            m.supplier_name,
            m.source_filename,
            m.sheet_row ? `${m.sheet_name} #${m.sheet_row}` : '',
            m.total_pdf,
            m.total_sheet,
            m.total_delta,
            m.status,
            m.mismatched_fields.join('; '),
          ]
            .map(csvEscape)
            .join(',')
        );
      }
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cross-verification-${report.id.slice(0, 8)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <PageHeader
        title="Cross Verification"
        subtitle="Deterministic numerical, entity, and 3-way PO + Delivery Note + Invoice reconciliation within your configured numeric tolerance."
      />

      {/* Comparison Builder */}
      <section className="bg-white border border-[#DFE6E2] rounded-xl p-5 mb-6">
        <div className="flex flex-col xl:flex-row xl:items-end gap-4">
          <div className="shrink-0">
            <p className="text-xs font-medium text-[#475569] mb-1.5">Comparison Mode</p>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F4F7F5] rounded-lg w-fit">
              <button
                type="button"
                onClick={() => setMode('pdf_vs_pdf')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  mode === 'pdf_vs_pdf' ? 'bg-white text-[#065F46] font-semibold shadow-xs' : 'text-[#556860]'
                }`}
              >
                PDF vs PDF
              </button>
              <button
                type="button"
                onClick={() => setMode('pdf_vs_spreadsheet')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  mode === 'pdf_vs_spreadsheet' ? 'bg-white text-[#065F46] font-semibold shadow-xs' : 'text-[#556860]'
                }`}
              >
                PDF vs Excel / CSV
              </button>
              <button
                type="button"
                onClick={() => setMode('three_way_match')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  mode === 'three_way_match' ? 'bg-white text-[#065F46] font-semibold shadow-xs' : 'text-[#556860]'
                }`}
              >
                3-Way Match (PO + GRN + Inv)
              </button>
            </div>
          </div>

          {mode === 'pdf_vs_pdf' && (
            <>
              <div className="flex-1 min-w-[200px]">
                <label htmlFor="cv-left" className="block text-xs font-medium text-[#475569] mb-1.5">
                  Primary Document
                </label>
                <select
                  id="cv-left"
                  value={leftId}
                  onChange={(e) => setLeftId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
                >
                  {invoiceDocs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.original_name} ({d.invoice_number ?? 'No ID'})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex-1 min-w-[200px]">
                <label htmlFor="cv-right" className="block text-xs font-medium text-[#475569] mb-1.5">
                  Comparison Document
                </label>
                <select
                  id="cv-right"
                  value={rightId}
                  onChange={(e) => setRightId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
                >
                  {invoiceDocs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.original_name} ({d.invoice_number ?? 'No ID'})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          {mode === 'pdf_vs_spreadsheet' && (
            <div className="flex-1 min-w-[240px]">
              <label htmlFor="cv-sheet" className="block text-xs font-medium text-[#475569] mb-1.5">
                Ledger Spreadsheet (compares all extracted PDFs/images)
              </label>
              <select
                id="cv-sheet"
                value={sheetId}
                onChange={(e) => setSheetId(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
              >
                {sheetDocs.length === 0 && <option value="">No spreadsheets uploaded</option>}
                {sheetDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.original_name} ({d.file_type.toUpperCase()})
                  </option>
                ))}
              </select>
            </div>
          )}

          {mode === 'three_way_match' && (
            <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-3 min-w-0">
              <div>
                <div className="flex items-center justify-between gap-1 mb-1.5">
                  <label htmlFor="cv-po" className="text-xs font-medium text-[#475569]">
                    Purchase Order (PO)
                  </label>
                  {poId && (
                    <button
                      type="button"
                      onClick={() => void handleTagDoc(poId, 'purchase_order')}
                      className="text-[10.5px] text-[#047857] hover:underline"
                    >
                      Tag as PO
                    </button>
                  )}
                </div>
                <select
                  id="cv-po"
                  value={poId}
                  onChange={(e) => setPoId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
                >
                  {sortPreferred(invoiceDocs, 'purchase_order').map((d) => (
                    <option key={d.id} value={d.id}>
                      [{docCategoryLabel(d.doc_category)}] {d.original_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between gap-1 mb-1.5">
                  <label htmlFor="cv-grn" className="text-xs font-medium text-[#475569]">
                    Delivery Note / GRN
                  </label>
                  {grnId && (
                    <button
                      type="button"
                      onClick={() => void handleTagDoc(grnId, 'delivery_note')}
                      className="text-[10.5px] text-[#047857] hover:underline"
                    >
                      Tag as GRN
                    </button>
                  )}
                </div>
                <select
                  id="cv-grn"
                  value={grnId}
                  onChange={(e) => setGrnId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
                >
                  {sortPreferred(invoiceDocs, 'delivery_note').map((d) => (
                    <option key={d.id} value={d.id}>
                      [{docCategoryLabel(d.doc_category)}] {d.original_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between gap-1 mb-1.5">
                  <label htmlFor="cv-inv" className="text-xs font-medium text-[#475569]">
                    Supplier Invoice
                  </label>
                  {invId && (
                    <button
                      type="button"
                      onClick={() => void handleTagDoc(invId, 'invoice')}
                      className="text-[10.5px] text-[#047857] hover:underline"
                    >
                      Tag as Invoice
                    </button>
                  )}
                </div>
                <select
                  id="cv-inv"
                  value={invId}
                  onChange={(e) => setInvId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#F8FAF9] border border-[#DFE6E2] rounded-lg text-[#0F1C17]"
                >
                  {sortPreferred(invoiceDocs, 'invoice').map((d) => (
                    <option key={d.id} value={d.id}>
                      [{docCategoryLabel(d.doc_category)}] {d.original_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={running}
            onClick={handleRun}
            className="inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 h-[36px]"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitCompareArrows className="w-3.5 h-3.5" />}
            Run Comparison
          </button>
        </div>
      </section>

      <div className="space-y-6">
        {/* Active Comparison Report */}
        <section className="bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
          {!activeReport ? (
            <EmptyState
              title="No comparison report selected"
              description="Run a PDF vs PDF, PDF vs Excel/CSV, or 3-Way PO + Delivery Note + Invoice comparison above."
            />
          ) : (
            <>
              <div className="px-5 py-4 border-b border-[#DFE6E2] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-sm font-semibold text-[#0F1C17]">
                      {activeReport.mode === 'three_way_match' && activeReport.third_filename
                        ? `PO: ${activeReport.left_filename} · GRN: ${activeReport.right_filename} · Inv: ${activeReport.third_filename}`
                        : `${activeReport.left_filename} vs ${activeReport.right_filename}`}
                    </h2>
                    <StatusText status={activeReport.summary_status} />
                  </div>
                  <p className="mt-1 text-xs text-[#556860] tabular-nums">
                    {activeReport.match_count} match · {activeReport.mismatch_count} mismatch ·{' '}
                    {activeReport.missing_count} missing · {formatDateTime(activeReport.created_at)}
                    {activeReport.three_way_summary
                      ? ` · Tolerance ±${activeReport.three_way_summary.tolerance_used}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => exportReportCsv(activeReport)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#2F4039] border border-[#DFE6E2] rounded-lg hover:bg-[#ECFDF5] hover:text-[#065F46]"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Export CSV
                </button>
              </div>

              {activeReport.mode === 'three_way_match' && activeReport.three_way_summary ? (() => {
                const currencyRow = activeReport.three_way_summary.field_rows.find((r) => r.field === 'currency');
                const poCurrency = typeof currencyRow?.po_value === 'string' ? currencyRow.po_value : undefined;
                const grnCurrency = typeof currencyRow?.grn_value === 'string' ? currencyRow.grn_value : undefined;
                const invCurrency = typeof currencyRow?.invoice_value === 'string' ? currencyRow.invoice_value : undefined;
                const formatThreeWayCell = (field: string, value: string | number | null, currency?: string) => {
                  if (value === null || value === undefined || value === '') return '—';
                  if ((field === 'subtotal' || field === 'tax' || field === 'total') && typeof value === 'number') {
                    return formatCurrency(value, currency);
                  }
                  return String(value);
                };
                return (
                <div className="divide-y divide-[#DFE6E2]">
                  {/* Header Comparison Table */}
                  <div className="overflow-x-auto data-scroll">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                          <th className="px-5 py-2.5 font-medium">Header Field</th>
                          <th className="px-4 py-2.5 font-medium">PO Value</th>
                          <th className="px-4 py-2.5 font-medium">Delivery Note / GRN</th>
                          <th className="px-4 py-2.5 font-medium">Invoice Value</th>
                          <th className="px-4 py-2.5 font-medium text-right">Delta</th>
                          <th className="px-5 py-2.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EDF1EF]">
                        {activeReport.three_way_summary.field_rows.map((row) => (
                          <tr
                            key={row.field}
                            className={row.status === 'mismatch' ? 'bg-[#FEF2F2]/40' : 'hover:bg-[#F6FBF8]'}
                          >
                            <td className="px-5 py-3 font-medium text-[#0F1C17]">
                              <div>{row.label}</div>
                              <div className="text-[11px] font-normal text-[#556860]">{row.notes}</div>
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-[#334155]">
                              {formatThreeWayCell(row.field, row.po_value, poCurrency)}
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-[#334155]">
                              {formatThreeWayCell(row.field, row.grn_value, grnCurrency)}
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-[#334155]">
                              {formatThreeWayCell(row.field, row.invoice_value, invCurrency)}
                            </td>
                            <td
                              className={`px-4 py-3 font-mono tabular-nums text-right ${
                                row.delta !== null && Math.abs(row.delta) > 0.01
                                  ? 'text-[#B91C1C] font-semibold'
                                  : 'text-[#64748B]'
                              }`}
                            >
                              {row.delta !== null ? `${row.delta > 0 ? '+' : ''}${row.delta.toFixed(2)}` : '—'}
                            </td>
                            <td className="px-5 py-3 whitespace-nowrap">
                              <StatusText status={row.status === 'missing' ? 'missing_right' : row.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Line-Item Quantity & Unit Price Reconciliation */}
                  <div>
                    <div className="px-5 py-3 bg-[#F8FAF9] border-b border-[#DFE6E2] flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-[#0F1C17]">
                        3-Way Line-Item Quantity &amp; Price Verification (
                        {activeReport.three_way_summary.line_item_rows.length})
                      </h3>
                      <div className="flex items-center gap-3 text-[11px]">
                        <button
                          type="button"
                          onClick={() => onOpenDocument(activeReport.three_way_summary!.po_document_id)}
                          className="text-[#047857] hover:underline"
                        >
                          Open PO
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenDocument(activeReport.three_way_summary!.grn_document_id)}
                          className="text-[#047857] hover:underline"
                        >
                          Open GRN
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenDocument(activeReport.three_way_summary!.invoice_document_id)}
                          className="text-[#047857] hover:underline"
                        >
                          Open Invoice
                        </button>
                      </div>
                    </div>
                    <div className="overflow-x-auto data-scroll">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                            <th className="px-5 py-2.5 font-medium">Description</th>
                            <th className="px-3 py-2.5 font-medium text-right">PO Qty</th>
                            <th className="px-3 py-2.5 font-medium text-right">GRN Qty</th>
                            <th className="px-3 py-2.5 font-medium text-right">Inv Qty</th>
                            <th className="px-3 py-2.5 font-medium text-right">PO Unit</th>
                            <th className="px-3 py-2.5 font-medium text-right">Inv Unit</th>
                            <th className="px-5 py-2.5 font-medium">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EDF1EF]">
                          {activeReport.three_way_summary.line_item_rows.map((line, idx) => (
                            <tr
                              key={idx}
                              className={
                                line.status === 'qty_mismatch' || line.status === 'price_mismatch'
                                  ? 'bg-[#FEF2F2]/40'
                                  : line.status === 'missing'
                                    ? 'bg-[#FFFBEB]/40'
                                    : 'hover:bg-[#F6FBF8]'
                              }
                            >
                              <td className="px-5 py-3">
                                <div className="font-medium text-[#0F1C17]">{line.description}</div>
                                <div className="text-[11px] text-[#556860]">{line.notes}</div>
                              </td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums">{line.po_qty ?? '—'}</td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums">{line.grn_qty ?? '—'}</td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums">{line.invoice_qty ?? '—'}</td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums">
                                {line.po_unit_price !== null ? formatCurrency(line.po_unit_price, poCurrency) : '—'}
                              </td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums">
                                {line.invoice_unit_price !== null ? formatCurrency(line.invoice_unit_price, invCurrency) : '—'}
                              </td>
                              <td className="px-5 py-3 whitespace-nowrap">
                                <StatusText
                                  status={
                                    line.status === 'match'
                                      ? 'match'
                                      : line.status === 'missing'
                                        ? 'missing_right'
                                        : 'mismatch'
                                  }
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
                );
              })() : (
                <div className="overflow-x-auto data-scroll">
                  {activeReport.mode === 'pdf_vs_pdf' ? (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                          <th className="px-5 py-2.5 font-medium">Field</th>
                          <th className="px-4 py-2.5 font-medium">Primary Value</th>
                          <th className="px-4 py-2.5 font-medium">Comparison Value</th>
                          <th className="px-4 py-2.5 font-medium text-right">Delta</th>
                          <th className="px-5 py-2.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EDF1EF]">
                        {activeReport.field_comparisons.map((row) => (
                          <tr
                            key={row.field}
                            className={row.status === 'mismatch' ? 'bg-[#FEF2F2]/40' : 'hover:bg-[#F6FBF8]'}
                          >
                            <td className="px-5 py-3 font-medium text-[#0F1C17]">
                              <div>{row.label}</div>
                              <div className="text-[11px] font-normal text-[#556860]">{row.notes}</div>
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-[#334155]">
                              <div>{row.left_value ?? 'null'}</div>
                              {row.left_evidence && (
                                <div className="text-[10px] text-[#64748B] mt-0.5 truncate max-w-[260px]" title={row.left_evidence}>
                                  {row.left_evidence}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-[#334155]">
                              <div>{row.right_value ?? 'null'}</div>
                              {row.right_evidence && (
                                <div className="text-[10px] text-[#64748B] mt-0.5 truncate max-w-[260px]" title={row.right_evidence}>
                                  {row.right_evidence}
                                </div>
                              )}
                            </td>
                            <td
                              className={`px-4 py-3 font-mono tabular-nums text-right whitespace-nowrap ${
                                row.delta !== null && Math.abs(row.delta) > 0.01
                                  ? 'text-[#B91C1C] font-semibold'
                                  : 'text-[#64748B]'
                              }`}
                            >
                              {row.delta !== null ? `${row.delta > 0 ? '+' : ''}${row.delta.toFixed(2)}` : '—'}
                            </td>
                            <td className="px-5 py-3 whitespace-nowrap">
                              <StatusText status={row.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                          <th className="px-5 py-2.5 font-medium">Invoice # / Supplier</th>
                          <th className="px-4 py-2.5 font-medium">Source Mapping</th>
                          <th className="px-4 py-2.5 font-medium text-right">PDF Total</th>
                          <th className="px-4 py-2.5 font-medium text-right">Sheet Total</th>
                          <th className="px-4 py-2.5 font-medium text-right">Delta</th>
                          <th className="px-5 py-2.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EDF1EF]">
                        {activeReport.record_matches.map((m, idx) => {
                          const currComp = m.comparisons.find((c) => c.field === 'currency');
                          const rowCurrency =
                            typeof currComp?.left_value === 'string'
                              ? currComp.left_value
                              : typeof currComp?.right_value === 'string'
                                ? currComp.right_value
                                : undefined;
                          return (
                            <tr
                              key={idx}
                              className={
                                m.status === 'mismatch'
                                  ? 'bg-[#FEF2F2]/40'
                                  : m.status === 'only_in_pdf' || m.status === 'only_in_spreadsheet'
                                    ? 'bg-[#FFFBEB]/40'
                                    : 'hover:bg-[#F6FBF8]'
                              }
                            >
                              <td className="px-5 py-3">
                                <div className="font-mono font-medium text-[#0F1C17]">
                                  {m.invoice_number ?? 'No ID'}
                                </div>
                                <div className="text-[11px] text-[#556860] truncate max-w-[240px]">
                                  {m.supplier_name ?? '—'}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-[11px] text-[#475569]">
                                {m.source_doc_id ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenDocument(m.source_doc_id!)}
                                    className="hover:text-[#047857] hover:underline block truncate max-w-[260px]"
                                  >
                                    {m.source_filename}
                                  </button>
                                ) : (
                                  <span className="text-[#94A3B8]">No PDF matched</span>
                                )}
                                <div className="text-[#64748B] mt-0.5">
                                  {m.sheet_row ? `${m.sheet_name} row #${m.sheet_row}` : 'Missing in sheet'}
                                </div>
                              </td>
                              <td className="px-4 py-3 font-mono tabular-nums text-right whitespace-nowrap">
                                {formatCurrency(m.total_pdf, rowCurrency)}
                              </td>
                              <td className="px-4 py-3 font-mono tabular-nums text-right whitespace-nowrap">
                                {formatCurrency(m.total_sheet, rowCurrency)}
                              </td>
                              <td
                                className={`px-4 py-3 font-mono tabular-nums text-right whitespace-nowrap ${
                                  m.total_delta !== null && Math.abs(m.total_delta) > 0.01
                                    ? 'text-[#B91C1C] font-semibold'
                                    : 'text-[#64748B]'
                                }`}
                              >
                                {m.total_delta !== null
                                  ? `${m.total_delta > 0 ? '+' : ''}${m.total_delta.toFixed(2)}`
                                  : '—'}
                              </td>
                              <td className="px-5 py-3 whitespace-nowrap">
                                <StatusText status={m.status} />
                                {m.mismatched_fields.length > 0 && (
                                  <div className="text-[10px] text-[#64748B] mt-0.5 font-mono">
                                    {m.mismatched_fields.join(', ')}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </>
          )}
        </section>

        {/* Saved Verification History */}
        <section className="bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DFE6E2]">
            <h3 className="text-sm font-semibold text-[#0F1C17]">Saved Comparisons ({history.length})</h3>
          </div>
          {history.length === 0 ? (
            <EmptyState
              title="No history yet"
              description="Completed cross-verifications appear here for audit reference."
            />
          ) : (
            <div className="overflow-x-auto data-scroll">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#DFE6E2] bg-[#F8FAF9] text-[#556860]">
                    <th className="px-5 py-2.5 font-medium">Mode</th>
                    <th className="px-4 py-2.5 font-medium">Comparison</th>
                    <th className="px-4 py-2.5 font-medium text-right">Counts</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-5 py-2.5 font-medium text-right">Run Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1EF]">
                  {history.map((item) => (
                    <tr
                      key={item.id}
                      className={`hover:bg-[#F6FBF8] transition-colors ${
                        activeReport?.id === item.id ? 'bg-[#ECFDF5]/60' : ''
                      }`}
                    >
                      <td className="px-5 py-3 font-mono text-[#556860] whitespace-nowrap">
                        {item.mode === 'three_way_match'
                          ? '3-Way Match'
                          : item.mode === 'pdf_vs_pdf'
                            ? 'PDF vs PDF'
                            : 'PDF vs Sheet'}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => setActiveReport(item)}
                          className="font-medium text-[#0F1C17] hover:text-[#047857] text-left"
                        >
                          {item.mode === 'three_way_match' && item.third_filename
                            ? `${item.left_filename} · ${item.right_filename} · ${item.third_filename}`
                            : `${item.left_filename} vs ${item.right_filename}`}
                        </button>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-[#475569] whitespace-nowrap">
                        {item.match_count} match · {item.mismatch_count} mismatch · {item.missing_count} missing
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusText status={item.summary_status} />
                      </td>
                      <td className="px-5 py-3 font-mono text-[#64748B] text-right tabular-nums whitespace-nowrap">
                        {formatDateTime(item.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
