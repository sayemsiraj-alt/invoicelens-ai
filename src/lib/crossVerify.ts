import { normalizeCurrencyCode } from './format';
import { normalizeIdentifier, tokenOverlapSimilarity } from './validation';
import type {
  FieldComparisonRow,
  FieldEvidence,
  LineItem,
  SpreadsheetRecord,
  ThreeWayFieldRow,
  ThreeWayLineItemRow,
  ThreeWaySummary,
} from './types';

export interface ComparableInvoice {
  document_id: string;
  filename: string;
  invoice_number: string | null;
  po_number?: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  line_items?: LineItem[];
  field_evidence?: FieldEvidence[];
}

export interface PdfVsPdfResult {
  summary_status: 'matched' | 'discrepancies' | 'missing_records';
  match_count: number;
  mismatch_count: number;
  missing_count: number;
  field_comparisons: FieldComparisonRow[];
}

export interface RecordMatchEntry {
  invoice_number: string | null;
  supplier_name: string | null;
  source_doc_id: string | null;
  source_filename: string | null;
  sheet_row: number | null;
  sheet_name: string | null;
  status: 'matched' | 'mismatch' | 'only_in_pdf' | 'only_in_spreadsheet';
  total_pdf: number | null;
  total_sheet: number | null;
  total_delta: number | null;
  mismatched_fields: string[];
  comparisons: FieldComparisonRow[];
}

export interface PdfVsSpreadsheetResult {
  summary_status: 'matched' | 'discrepancies' | 'missing_records';
  match_count: number;
  mismatch_count: number;
  missing_count: number;
  record_matches: RecordMatchEntry[];
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function findEvidence(evidence: FieldEvidence[] | undefined, field: string): string | null {
  if (!evidence) return null;
  const hit = evidence.find((e) => e.field === field && e.snippet);
  if (!hit?.snippet) return null;
  return hit.page ? `Page ${hit.page}: "${hit.snippet}"` : `"${hit.snippet}"`;
}

function compareStringField(
  field: string,
  label: string,
  left: string | null | undefined,
  right: string | null | undefined,
  mode: 'exact_id' | 'date' | 'company' | 'currency',
  leftEvidence?: string | null,
  rightEvidence?: string | null
): FieldComparisonRow {
  const lClean = left?.trim() || null;
  const rClean = right?.trim() || null;

  if (!lClean && !rClean) {
    return {
      field,
      label,
      left_value: null,
      right_value: null,
      status: 'both_missing',
      delta: null,
      notes: 'Not available in either document.',
      left_evidence: leftEvidence ?? null,
      right_evidence: rightEvidence ?? null,
    };
  }
  if (!lClean) {
    return {
      field,
      label,
      left_value: null,
      right_value: rClean,
      status: 'missing_left',
      delta: null,
      notes: 'Missing in primary document.',
      left_evidence: leftEvidence ?? null,
      right_evidence: rightEvidence ?? null,
    };
  }
  if (!rClean) {
    return {
      field,
      label,
      left_value: lClean,
      right_value: null,
      status: 'missing_right',
      delta: null,
      notes: 'Missing in comparison document.',
      left_evidence: leftEvidence ?? null,
      right_evidence: rightEvidence ?? null,
    };
  }

  let matched = false;
  let notes = '';

  if (mode === 'exact_id') {
    matched = normalizeIdentifier(lClean) === normalizeIdentifier(rClean);
    notes = matched ? 'Identifiers match after normalization.' : 'Invoice identifiers do not match.';
  } else if (mode === 'currency') {
    const lc = normalizeCurrencyCode(lClean);
    const rc = normalizeCurrencyCode(rClean);
    matched = lc === rc;
    notes = matched ? `Both denominated in ${lc}.` : `Currency mismatch: ${lc} vs ${rc}.`;
  } else if (mode === 'date') {
    const ld = new Date(lClean);
    const rd = new Date(rClean);
    if (!Number.isNaN(ld.getTime()) && !Number.isNaN(rd.getTime())) {
      const lIso = ld.toISOString().slice(0, 10);
      const rIso = rd.toISOString().slice(0, 10);
      matched = lIso === rIso;
      notes = matched ? `Dates align (${lIso}).` : `Date mismatch: ${lIso} vs ${rIso}.`;
    } else {
      matched = lClean.toLowerCase() === rClean.toLowerCase();
      notes = matched ? 'Raw date strings match.' : 'Date values differ or could not be normalized.';
    }
  } else {
    const sim = tokenOverlapSimilarity(lClean, rClean);
    matched = sim >= 0.75 || lClean.toLowerCase() === rClean.toLowerCase();
    notes = matched
      ? sim === 1
        ? 'Entity names match.'
        : `Entity names match (${Math.round(sim * 100)}% token overlap).`
      : `Entity names conflict (${Math.round(sim * 100)}% token overlap).`;
  }

  return {
    field,
    label,
    left_value: lClean,
    right_value: rClean,
    status: matched ? 'match' : 'mismatch',
    delta: null,
    notes,
    left_evidence: leftEvidence ?? null,
    right_evidence: rightEvidence ?? null,
  };
}

function compareNumericField(
  field: string,
  label: string,
  left: number | null | undefined,
  right: number | null | undefined,
  tolerance = 0.01,
  leftEvidence?: string | null,
  rightEvidence?: string | null
): FieldComparisonRow {
  const lValid = typeof left === 'number' && Number.isFinite(left);
  const rValid = typeof right === 'number' && Number.isFinite(right);

  if (!lValid && !rValid) {
    return {
      field,
      label,
      left_value: null,
      right_value: null,
      status: 'both_missing',
      delta: null,
      notes: 'Numeric value missing from both sources.',
      left_evidence: leftEvidence ?? null,
      right_evidence: rightEvidence ?? null,
    };
  }
  if (!lValid) {
    return {
      field,
      label,
      left_value: null,
      right_value: round2(right!),
      status: 'missing_left',
      delta: null,
      notes: 'Numeric value missing in primary document.',
      left_evidence: leftEvidence ?? null,
      right_evidence: rightEvidence ?? null,
    };
  }
  if (!rValid) {
    return {
      field,
      label,
      left_value: round2(left!),
      right_value: null,
      status: 'missing_right',
      delta: null,
      notes: 'Numeric value missing in comparison document.',
      left_evidence: leftEvidence ?? null,
      right_evidence: rightEvidence ?? null,
    };
  }

  const lVal = round2(left!);
  const rVal = round2(right!);
  const delta = round2(lVal - rVal);
  const matched = Math.abs(delta) <= tolerance;

  return {
    field,
    label,
    left_value: lVal,
    right_value: rVal,
    status: matched ? 'match' : 'mismatch',
    delta,
    notes: matched
      ? `Exact numeric match within ±${tolerance.toFixed(2)}.`
      : `Variance of ${delta > 0 ? '+' : ''}${delta.toFixed(2)} detected.`,
    left_evidence: leftEvidence ?? null,
    right_evidence: rightEvidence ?? null,
  };
}

/**
 * Deterministic PDF-vs-PDF field and financial comparison.
 */
export function comparePdfInvoices(
  left: ComparableInvoice,
  right: ComparableInvoice,
  tolerance = 0.01
): PdfVsPdfResult {
  const rows: FieldComparisonRow[] = [
    compareStringField(
      'invoice_number',
      'Invoice Number',
      left.invoice_number,
      right.invoice_number,
      'exact_id',
      findEvidence(left.field_evidence, 'invoice_number'),
      findEvidence(right.field_evidence, 'invoice_number')
    ),
    compareStringField(
      'invoice_date',
      'Invoice Date',
      left.invoice_date,
      right.invoice_date,
      'date',
      findEvidence(left.field_evidence, 'invoice_date'),
      findEvidence(right.field_evidence, 'invoice_date')
    ),
    compareStringField(
      'supplier_name',
      'Supplier Name',
      left.supplier_name,
      right.supplier_name,
      'company',
      findEvidence(left.field_evidence, 'supplier_name'),
      findEvidence(right.field_evidence, 'supplier_name')
    ),
    compareStringField(
      'customer_name',
      'Customer Name',
      left.customer_name,
      right.customer_name,
      'company',
      findEvidence(left.field_evidence, 'customer_name'),
      findEvidence(right.field_evidence, 'customer_name')
    ),
    compareStringField(
      'currency',
      'Currency',
      left.currency,
      right.currency,
      'currency',
      findEvidence(left.field_evidence, 'currency'),
      findEvidence(right.field_evidence, 'currency')
    ),
    compareNumericField(
      'subtotal',
      'Subtotal',
      left.subtotal,
      right.subtotal,
      tolerance,
      findEvidence(left.field_evidence, 'subtotal'),
      findEvidence(right.field_evidence, 'subtotal')
    ),
    compareNumericField(
      'tax',
      'Tax',
      left.tax,
      right.tax,
      tolerance,
      findEvidence(left.field_evidence, 'tax'),
      findEvidence(right.field_evidence, 'tax')
    ),
    compareNumericField(
      'total',
      'Total',
      left.total,
      right.total,
      tolerance,
      findEvidence(left.field_evidence, 'total'),
      findEvidence(right.field_evidence, 'total')
    ),
  ];

  const matchCount = rows.filter((r) => r.status === 'match').length;
  const mismatchCount = rows.filter((r) => r.status === 'mismatch').length;
  const missingCount = rows.filter((r) => r.status === 'missing_left' || r.status === 'missing_right').length;

  const summaryStatus =
    mismatchCount > 0 ? 'discrepancies' : missingCount > 0 ? 'missing_records' : 'matched';

  return {
    summary_status: summaryStatus,
    match_count: matchCount,
    mismatch_count: mismatchCount,
    missing_count: missingCount,
    field_comparisons: rows,
  };
}

/**
 * Deterministic PDF-vs-Excel/CSV ledger reconciliation engine.
 */
export function compareInvoicesAgainstSpreadsheet(
  pdfs: ComparableInvoice[],
  sheetRecords: SpreadsheetRecord[],
  tolerance = 0.01
): PdfVsSpreadsheetResult {
  const usedSheetIndices = new Set<number>();
  const matches: RecordMatchEntry[] = [];

  for (const pdf of pdfs) {
    const pdfInvNorm = normalizeIdentifier(pdf.invoice_number);
    let bestIdx = -1;
    let bestScore = -1;

    for (let i = 0; i < sheetRecords.length; i++) {
      if (usedSheetIndices.has(i)) continue;
      const row = sheetRecords[i];
      const rowInvNorm = normalizeIdentifier(row.invoice_number);

      if (pdfInvNorm && rowInvNorm && pdfInvNorm === rowInvNorm) {
        bestIdx = i;
        bestScore = 100;
        break;
      }

      // Fallback fuzzy match when invoice number differs slightly or is missing
      const supSim = tokenOverlapSimilarity(pdf.supplier_name, row.supplier_name);
      const totalClose =
        pdf.total !== null &&
        row.total !== null &&
        Math.abs(pdf.total - row.total) <= Math.max(tolerance, 1.0);
      const score = (supSim >= 0.6 ? 50 * supSim : 0) + (totalClose ? 35 : 0);
      if (score >= 60 && score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) {
      matches.push({
        invoice_number: pdf.invoice_number,
        supplier_name: pdf.supplier_name,
        source_doc_id: pdf.document_id,
        source_filename: pdf.filename,
        sheet_row: null,
        sheet_name: null,
        status: 'only_in_pdf',
        total_pdf: pdf.total,
        total_sheet: null,
        total_delta: null,
        mismatched_fields: ['missing_in_spreadsheet'],
        comparisons: [],
      });
      continue;
    }

    usedSheetIndices.add(bestIdx);
    const row = sheetRecords[bestIdx];

    const comparisons: FieldComparisonRow[] = [
      compareStringField('invoice_number', 'Invoice Number', pdf.invoice_number, row.invoice_number, 'exact_id'),
      compareStringField('invoice_date', 'Invoice Date', pdf.invoice_date, row.invoice_date, 'date'),
      compareStringField('supplier_name', 'Supplier Name', pdf.supplier_name, row.supplier_name, 'company'),
      compareStringField('currency', 'Currency', pdf.currency, row.currency, 'currency'),
      compareNumericField('subtotal', 'Subtotal', pdf.subtotal, row.subtotal, tolerance),
      compareNumericField('tax', 'Tax', pdf.tax, row.tax, tolerance),
      compareNumericField('total', 'Total', pdf.total, row.total, tolerance),
    ];

    const mismatchedFields = comparisons
      .filter((c) => c.status === 'mismatch' || c.status === 'missing_left' || c.status === 'missing_right')
      .map((c) => c.field);

    const totalDelta =
      pdf.total !== null && row.total !== null && Number.isFinite(pdf.total) && Number.isFinite(row.total)
        ? round2(pdf.total - row.total)
        : null;

    const hasMismatch = comparisons.some((c) => c.status === 'mismatch');

    matches.push({
      invoice_number: pdf.invoice_number ?? row.invoice_number,
      supplier_name: pdf.supplier_name ?? row.supplier_name,
      source_doc_id: pdf.document_id,
      source_filename: pdf.filename,
      sheet_row: row.row_index,
      sheet_name: row.sheet_name,
      status: hasMismatch ? 'mismatch' : 'matched',
      total_pdf: pdf.total,
      total_sheet: row.total,
      total_delta: totalDelta,
      mismatched_fields: mismatchedFields,
      comparisons,
    });
  }

  // Flag spreadsheet rows with no matching PDF
  for (let i = 0; i < sheetRecords.length; i++) {
    if (usedSheetIndices.has(i)) continue;
    const row = sheetRecords[i];
    matches.push({
      invoice_number: row.invoice_number,
      supplier_name: row.supplier_name,
      source_doc_id: null,
      source_filename: null,
      sheet_row: row.row_index,
      sheet_name: row.sheet_name,
      status: 'only_in_spreadsheet',
      total_pdf: null,
      total_sheet: row.total,
      total_delta: null,
      mismatched_fields: ['missing_pdf_source'],
      comparisons: [],
    });
  }

  const matchCount = matches.filter((m) => m.status === 'matched').length;
  const mismatchCount = matches.filter((m) => m.status === 'mismatch').length;
  const missingCount = matches.filter(
    (m) => m.status === 'only_in_pdf' || m.status === 'only_in_spreadsheet'
  ).length;

  const summaryStatus =
    mismatchCount > 0 ? 'discrepancies' : missingCount > 0 ? 'missing_records' : 'matched';

  return {
    summary_status: summaryStatus,
    match_count: matchCount,
    mismatch_count: mismatchCount,
    missing_count: missingCount,
    record_matches: matches,
  };
}

export interface ThreeWayMatchResult {
  summary_status: 'matched' | 'discrepancies' | 'missing_records';
  match_count: number;
  mismatch_count: number;
  missing_count: number;
  three_way_summary: ThreeWaySummary;
}

function lineDescriptionSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const na = (a ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const nb = (b ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const setA = new Set(na.split(' ').filter((w) => w.length >= 2));
  const setB = new Set(nb.split(' ').filter((w) => w.length >= 2));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter++;
  }
  return inter / Math.max(setA.size, setB.size);
}

function findMatchingLineItem(
  items: LineItem[],
  used: Set<number>,
  targetDesc: string | null
): { index: number; item: LineItem } | null {
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < items.length; i++) {
    if (used.has(i)) continue;
    const sim = lineDescriptionSimilarity(targetDesc, items[i].description);
    if (sim > bestScore) {
      bestScore = sim;
      bestIdx = i;
    }
  }
  if (bestIdx !== -1 && bestScore >= 0.45) {
    used.add(bestIdx);
    return { index: bestIdx, item: items[bestIdx] };
  }
  return null;
}

/**
 * Deterministic 3-Way Match engine: Purchase Order (PO) + Delivery Note / GRN + Supplier Invoice.
 * Compares supplier, PO reference #, currency, line-item quantities & unit prices, subtotal, tax, and total.
 */
export function compareThreeWayDocuments(
  po: ComparableInvoice,
  grn: ComparableInvoice,
  invoice: ComparableInvoice,
  tolerance = 0.01
): ThreeWayMatchResult {
  const poRef = po.po_number?.trim() || po.invoice_number?.trim() || null;
  const grnRef = grn.po_number?.trim() || grn.invoice_number?.trim() || null;
  const invRef = invoice.po_number?.trim() || null;

  const fieldRows: ThreeWayFieldRow[] = [];

  // 1. PO Reference Number across all 3 documents
  const refs = [poRef, grnRef, invRef].filter((x): x is string => Boolean(x));
  if (refs.length < 2) {
    fieldRows.push({
      field: 'po_number',
      label: 'PO / Reference #',
      po_value: poRef,
      grn_value: grnRef,
      invoice_value: invRef,
      status: 'missing',
      delta: null,
      notes: 'PO reference number is missing from one or more documents.',
    });
  } else {
    const base = normalizeIdentifier(refs[0]);
    const allMatch =
      Boolean(poRef && grnRef && invRef) &&
      normalizeIdentifier(poRef) === base &&
      normalizeIdentifier(grnRef) === base &&
      normalizeIdentifier(invRef) === base;
    const availableMatch = refs.every((r) => normalizeIdentifier(r) === base);
    fieldRows.push({
      field: 'po_number',
      label: 'PO / Reference #',
      po_value: poRef,
      grn_value: grnRef,
      invoice_value: invRef,
      status: allMatch ? 'match' : availableMatch ? 'missing' : 'mismatch',
      delta: null,
      notes: allMatch
        ? `All 3 documents reference ${poRef}.`
        : availableMatch
          ? 'Present references match, but PO reference is missing on one document.'
          : 'PO reference identifiers conflict across documents.',
    });
  }

  // 2. Supplier Name across all 3
  const poSup = po.supplier_name?.trim() || null;
  const grnSup = grn.supplier_name?.trim() || null;
  const invSup = invoice.supplier_name?.trim() || null;
  if (!poSup || !grnSup || !invSup) {
    fieldRows.push({
      field: 'supplier_name',
      label: 'Supplier Name',
      po_value: poSup,
      grn_value: grnSup,
      invoice_value: invSup,
      status: 'missing',
      delta: null,
      notes: 'Supplier name missing in at least one document.',
    });
  } else {
    const s1 = tokenOverlapSimilarity(poSup, invSup);
    const s2 = tokenOverlapSimilarity(grnSup, invSup);
    const matched = s1 >= 0.7 && s2 >= 0.7;
    fieldRows.push({
      field: 'supplier_name',
      label: 'Supplier Name',
      po_value: poSup,
      grn_value: grnSup,
      invoice_value: invSup,
      status: matched ? 'match' : 'mismatch',
      delta: null,
      notes: matched ? 'Supplier entity aligns across PO, GRN, and Invoice.' : 'Supplier name differs across documents.',
    });
  }

  // 3. Currency across PO and Invoice (and GRN if present)
  const poCur = normalizeCurrencyCode(po.currency);
  const grnCur = normalizeCurrencyCode(grn.currency);
  const invCur = normalizeCurrencyCode(invoice.currency);
  const curList = [poCur, grnCur, invCur].filter((c): c is string => Boolean(c));
  if (!poCur || !invCur) {
    fieldRows.push({
      field: 'currency',
      label: 'Currency',
      po_value: poCur,
      grn_value: grnCur,
      invoice_value: invCur,
      status: 'missing',
      delta: null,
      notes: 'Currency missing on PO or Invoice.',
    });
  } else {
    const allSame = curList.every((c) => c === invCur);
    fieldRows.push({
      field: 'currency',
      label: 'Currency',
      po_value: poCur,
      grn_value: grnCur,
      invoice_value: invCur,
      status: allSame ? 'match' : 'mismatch',
      delta: null,
      notes: allSame ? `All documents denominated in ${invCur}.` : 'Currency conflict across documents.',
    });
  }

  // 4. Financial Totals (PO vs Invoice; GRN shown for context if quantified)
  const numericFields: Array<{ key: 'subtotal' | 'tax' | 'total'; label: string }> = [
    { key: 'subtotal', label: 'Subtotal' },
    { key: 'tax', label: 'Tax' },
    { key: 'total', label: 'Total Amount' },
  ];

  for (const nf of numericFields) {
    const pVal = typeof po[nf.key] === 'number' && Number.isFinite(po[nf.key]) ? round2(po[nf.key]!) : null;
    const gVal = typeof grn[nf.key] === 'number' && Number.isFinite(grn[nf.key]) ? round2(grn[nf.key]!) : null;
    const iVal =
      typeof invoice[nf.key] === 'number' && Number.isFinite(invoice[nf.key]) ? round2(invoice[nf.key]!) : null;

    if (pVal === null || iVal === null) {
      fieldRows.push({
        field: nf.key,
        label: nf.label,
        po_value: pVal,
        grn_value: gVal,
        invoice_value: iVal,
        status: 'missing',
        delta: null,
        notes: `${nf.label} missing on PO or Invoice.`,
      });
    } else {
      const delta = round2(iVal - pVal);
      const poInvOk = Math.abs(delta) <= tolerance;
      const grnOk = gVal === null || Math.abs(iVal - gVal) <= tolerance;
      const matched = poInvOk && grnOk;
      fieldRows.push({
        field: nf.key,
        label: nf.label,
        po_value: pVal,
        grn_value: gVal,
        invoice_value: iVal,
        status: matched ? 'match' : 'mismatch',
        delta,
        notes: matched
          ? `Invoice matches PO within ±${tolerance.toFixed(2)}.`
          : `Variance detected (Invoice − PO = ${delta >= 0 ? '+' : ''}${delta.toFixed(2)}).`,
      });
    }
  }

  // 5. Line-Item 3-Way Quantity & Price Reconciliation
  const poItems = po.line_items ?? [];
  const grnItems = grn.line_items ?? [];
  const invItems = invoice.line_items ?? [];
  const usedGrn = new Set<number>();
  const usedInv = new Set<number>();
  const lineItemRows: ThreeWayLineItemRow[] = [];

  for (const poItem of poItems) {
    const grnMatch = findMatchingLineItem(grnItems, usedGrn, poItem.description);
    const invMatch = findMatchingLineItem(invItems, usedInv, poItem.description);
    const poQty = poItem.quantity ?? null;
    const grnQty = grnMatch?.item.quantity ?? null;
    const invQty = invMatch?.item.quantity ?? null;
    const poUnit = poItem.unit_price ?? null;
    const invUnit = invMatch?.item.unit_price ?? null;
    const poAmt = poItem.amount ?? null;
    const invAmt = invMatch?.item.amount ?? null;

    let status: ThreeWayLineItemRow['status'] = 'match';
    let notes = 'Ordered, delivered, and billed quantities/prices match.';

    if (!grnMatch || !invMatch) {
      status = 'missing';
      notes = !grnMatch && !invMatch
        ? 'Line item missing on both Delivery Note and Invoice.'
        : !grnMatch
          ? 'Line item missing on Delivery Note (GRN).'
          : 'Line item missing on Invoice.';
    } else if (
      poQty !== null &&
      grnQty !== null &&
      invQty !== null &&
      (Math.abs(poQty - grnQty) > tolerance || Math.abs(invQty - grnQty) > tolerance || Math.abs(invQty - poQty) > tolerance)
    ) {
      status = 'qty_mismatch';
      notes = `Quantity mismatch: PO ${poQty} vs GRN ${grnQty} vs Invoice ${invQty}.`;
    } else if (
      (poUnit !== null && invUnit !== null && Math.abs(invUnit - poUnit) > tolerance) ||
      (poAmt !== null && invAmt !== null && Math.abs(invAmt - poAmt) > tolerance)
    ) {
      status = 'price_mismatch';
      const diff = poAmt !== null && invAmt !== null ? round2(invAmt - poAmt) : 0;
      notes = `Price/amount variance (${diff >= 0 ? '+' : ''}${diff.toFixed(2)}) between PO and Invoice.`;
    }

    lineItemRows.push({
      description: poItem.description || invMatch?.item.description || 'Line item',
      po_qty: poQty,
      grn_qty: grnQty,
      invoice_qty: invQty,
      po_unit_price: poUnit,
      invoice_unit_price: invUnit,
      po_amount: poAmt,
      invoice_amount: invAmt,
      status,
      notes,
    });
  }

  // Flag any extra items billed on the invoice that were not on the PO
  for (let i = 0; i < invItems.length; i++) {
    if (usedInv.has(i)) continue;
    const item = invItems[i];
    const grnMatch = findMatchingLineItem(grnItems, usedGrn, item.description);
    lineItemRows.push({
      description: item.description || `Unordered Invoice Item #${i + 1}`,
      po_qty: null,
      grn_qty: grnMatch?.item.quantity ?? null,
      invoice_qty: item.quantity ?? null,
      po_unit_price: null,
      invoice_unit_price: item.unit_price ?? null,
      po_amount: null,
      invoice_amount: item.amount ?? null,
      status: 'missing',
      notes: 'Billed on invoice with no matching Purchase Order line item.',
    });
  }

  const matchCount =
    fieldRows.filter((r) => r.status === 'match').length +
    lineItemRows.filter((r) => r.status === 'match').length;
  const mismatchCount =
    fieldRows.filter((r) => r.status === 'mismatch').length +
    lineItemRows.filter((r) => r.status === 'qty_mismatch' || r.status === 'price_mismatch').length;
  const missingCount =
    fieldRows.filter((r) => r.status === 'missing').length +
    lineItemRows.filter((r) => r.status === 'missing').length;

  const summaryStatus: ThreeWayMatchResult['summary_status'] =
    mismatchCount > 0 ? 'discrepancies' : missingCount > 0 ? 'missing_records' : 'matched';

  return {
    summary_status: summaryStatus,
    match_count: matchCount,
    mismatch_count: mismatchCount,
    missing_count: missingCount,
    three_way_summary: {
      po_document_id: po.document_id,
      po_filename: po.filename,
      grn_document_id: grn.document_id,
      grn_filename: grn.filename,
      invoice_document_id: invoice.document_id,
      invoice_filename: invoice.filename,
      tolerance_used: tolerance,
      field_rows: fieldRows,
      line_item_rows: lineItemRows,
    },
  };
}

