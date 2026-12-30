import fs from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as XLSX from 'xlsx';
import {
  addApprovalHistory,
  addAuditLog,
  addCorrectionHistory,
  createProcessingJob,
  getDashboardSummary,
  getDb,
  getExtractionByDocumentId,
  insertCrossVerification,
  insertDocument,
  replaceDocumentPages,
  updateDocument,
  updateProcessingJob,
  upsertExtractionResult,
} from './db';
import { computeSha256, MIME_BY_TYPE, resolveSafeUploadPath } from './fileSecurity';
import { attachRealPdfEvidenceBboxes, parseCsvFile, parseExcelWorkbook, parsePdfChunked } from './parsers';
import { runValidationAndSave } from './pipeline';
import {
  compareInvoicesAgainstSpreadsheet,
  comparePdfInvoices,
  compareThreeWayDocuments,
} from '../src/lib/crossVerify';
import type { ApprovalStatus, DocumentCategory, ExtractedInvoice } from '../src/lib/types';

export async function createRealInvoicePdf(
  filePath: string,
  lines: string[]
): Promise<void> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const page = pdfDoc.addPage([612, 792]);
  let y = 740;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isTitle = i === 0;
    const isHeader =
      line.startsWith('---') ||
      line.startsWith('TOTAL') ||
      line.startsWith('INVOICE');
    page.drawText(line, {
      x: 48,
      y,
      size: isTitle ? 16 : isHeader ? 11 : 10,
      font: isTitle || isHeader ? bold : font,
      color: rgb(0.06, 0.09, 0.16),
    });
    y -= isTitle ? 26 : 16;
  }
  const bytes = await pdfDoc.save();
  fs.writeFileSync(filePath, bytes);
}

/**
 * Populates an empty workspace with REAL PDF, XLSX, CSV, and corrupted test files on disk
 * using realistic synthetic Bangladeshi Taka (BDT) fixtures processed through the real parsers,
 * deterministic validation engine, and cross-verifier.
 */
export async function seedInitialWorkspaceIfEmpty(): Promise<void> {
  const summary = getDashboardSummary();
  if (summary.total_documents > 0) return;

  const docsSpec: Array<{
    storedName: string;
    originalName: string;
    lines: string[];
    extraction: ExtractedInvoice;
    corrupt?: boolean;
  }> = [
    {
      storedName: 'seed-inv-1042.pdf',
      originalName: 'INV-2026-1042_Northwind_Cloud.pdf',
      lines: [
        'NORTHWIND CLOUD INFRASTRUCTURE LLC',
        'INVOICE #: INV-2026-1042',
        'Invoice Date: 2026-11-18',
        'Bill To: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Compute Cluster Hosting | Qty: 2 | Unit: 120000.00 | Amount: 240000.00',
        'Line Item 2: Object Storage 12TB | Qty: 1 | Unit: 48000.00 | Amount: 48000.00',
        'Line Item 3: Managed Postgres HA | Qty: 1 | Unit: 62000.00 | Amount: 62000.00',
        '------------------------------------------------------------',
        'Subtotal: 350000.00',
        'Tax (8% VAT): 28000.00',
        'TOTAL: 378000.00 BDT',
      ],
      extraction: {
        invoice_number: 'INV-2026-1042',
        invoice_date: '2026-11-18',
        supplier_name: 'Northwind Cloud Infrastructure LLC',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 350000,
        tax: 28000,
        total: 378000,
        currency: 'BDT',
        line_items: [
          { description: 'Compute Cluster Hosting', quantity: 2, unit_price: 120000, amount: 240000, currency: 'BDT', source_page: 1, confidence: 0.99 },
          { description: 'Object Storage 12TB', quantity: 1, unit_price: 48000, amount: 48000, currency: 'BDT', source_page: 1, confidence: 0.98 },
          { description: 'Managed Postgres HA', quantity: 1, unit_price: 62000, amount: 62000, currency: 'BDT', source_page: 1, confidence: 0.98 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'INVOICE #: INV-2026-1042', page: 1, confidence: 0.99 },
          { field: 'invoice_date', snippet: 'Invoice Date: 2026-11-18', page: 1, confidence: 0.98 },
          { field: 'supplier_name', snippet: 'NORTHWIND CLOUD INFRASTRUCTURE LLC', page: 1, confidence: 0.99 },
          { field: 'customer_name', snippet: 'Bill To: Meridian Logistics Corp', page: 1, confidence: 0.97 },
          { field: 'subtotal', snippet: 'Subtotal: 350000.00', page: 1, confidence: 0.99 },
          { field: 'tax', snippet: 'Tax (8% VAT): 28000.00', page: 1, confidence: 0.98 },
          { field: 'total', snippet: 'TOTAL: 378000.00 BDT', page: 1, confidence: 0.99 },
        ],
        overall_confidence: 0.985,
      },
    },
    {
      storedName: 'seed-inv-1042-revised.pdf',
      originalName: 'INV-2026-1042_Northwind_Revised.pdf',
      lines: [
        'NORTHWIND CLOUD INFRASTRUCTURE LLC',
        'INVOICE #: INV-2026-1042',
        'Invoice Date: 2026-11-18',
        'Bill To: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Compute Cluster Hosting | Qty: 2 | Unit: 120000.00 | Amount: 240000.00',
        'Line Item 2: Object Storage 12TB | Qty: 1 | Unit: 55000.00 | Amount: 55000.00',
        'Line Item 3: Managed Postgres HA | Qty: 1 | Unit: 62000.00 | Amount: 62000.00',
        '------------------------------------------------------------',
        'Subtotal: 357000.00',
        'Tax (8% VAT): 28560.00',
        'TOTAL: 385560.00 BDT',
      ],
      extraction: {
        invoice_number: 'INV-2026-1042',
        invoice_date: '2026-11-18',
        supplier_name: 'Northwind Cloud Infrastructure LLC',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 357000,
        tax: 28560,
        total: 385560,
        currency: 'BDT',
        line_items: [
          { description: 'Compute Cluster Hosting', quantity: 2, unit_price: 120000, amount: 240000, currency: 'BDT', source_page: 1, confidence: 0.97 },
          { description: 'Object Storage 12TB', quantity: 1, unit_price: 55000, amount: 55000, currency: 'BDT', source_page: 1, confidence: 0.94 },
          { description: 'Managed Postgres HA', quantity: 1, unit_price: 62000, amount: 62000, currency: 'BDT', source_page: 1, confidence: 0.96 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'INVOICE #: INV-2026-1042', page: 1, confidence: 0.98 },
          { field: 'subtotal', snippet: 'Subtotal: 357000.00', page: 1, confidence: 0.96 },
          { field: 'total', snippet: 'TOTAL: 385560.00 BDT', page: 1, confidence: 0.97 },
        ],
        overall_confidence: 0.96,
      },
    },
    {
      storedName: 'seed-inv-2088.pdf',
      originalName: 'INV-2026-2088_Kestrel_Freight.pdf',
      lines: [
        'KESTREL GLOBAL FREIGHT LTD',
        'INVOICE #: INV-2026-2088',
        'Invoice Date: 2026-12-02',
        'Bill To: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Container Drayage - Chittagong Port | Qty: 3 | Unit: 45000.00 | Amount: 135000.00',
        'Line Item 2: Customs Brokerage Fee | Qty: 1 | Unit: 31000.00 | Amount: 31000.00',
        'Line Item 3: Fuel Surcharge | Qty: 1 | Unit: 19000.00 | Amount: 24000.00',
        '------------------------------------------------------------',
        'Subtotal: 190000.00',
        'Tax (0%): 0.00',
        'TOTAL: 195000.00 BDT',
      ],
      extraction: {
        invoice_number: 'INV-2026-2088',
        invoice_date: '2026-12-02',
        supplier_name: 'Kestrel Global Freight Ltd',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 190000,
        tax: 0,
        total: 195000,
        currency: 'BDT',
        line_items: [
          { description: 'Container Drayage - Chittagong Port', quantity: 3, unit_price: 45000, amount: 135000, currency: 'BDT', source_page: 1, confidence: 0.97 },
          { description: 'Customs Brokerage Fee', quantity: 1, unit_price: 31000, amount: 31000, currency: 'BDT', source_page: 1, confidence: 0.95 },
          { description: 'Fuel Surcharge', quantity: 1, unit_price: 19000, amount: 24000, currency: 'BDT', source_page: 1, confidence: 0.68 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'INVOICE #: INV-2026-2088', page: 1, confidence: 0.98 },
          { field: 'subtotal', snippet: 'Subtotal: 190000.00', page: 1, confidence: 0.95 },
          { field: 'total', snippet: 'TOTAL: 195000.00 BDT', page: 1, confidence: 0.94 },
        ],
        overall_confidence: 0.87,
      },
    },
    {
      storedName: 'seed-inv-3105.pdf',
      originalName: 'INV-2026-3105_Helios_Packaging.pdf',
      lines: [
        'HELIOS INDUSTRIAL PACKAGING GMBH',
        'INVOICE #: INV-2026-3105',
        'Invoice Date: 2026-12-10',
        'Bill To: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Corrugated Pallet Boxes | Qty: 500 | Unit: 210.00 | Amount: 105000.00',
        'Line Item 2: Biodegradable Void Fill | Qty: 40 | Unit: 1250.00 | Amount: 50000.00',
        '------------------------------------------------------------',
        'Subtotal: 155000.00',
        'Tax (19% VAT): 29450.00',
        'TOTAL: 184450.00 BDT',
      ],
      extraction: {
        invoice_number: 'INV-2026-3105',
        invoice_date: '2026-12-10',
        supplier_name: 'Helios Industrial Packaging GmbH',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 155000,
        tax: 29450,
        total: 184450,
        currency: 'BDT',
        line_items: [
          { description: 'Corrugated Pallet Boxes', quantity: 500, unit_price: 210, amount: 105000, currency: 'BDT', source_page: 1, confidence: 0.98 },
          { description: 'Biodegradable Void Fill', quantity: 40, unit_price: 1250, amount: 50000, currency: 'BDT', source_page: 1, confidence: 0.97 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'INVOICE #: INV-2026-3105', page: 1, confidence: 0.99 },
          { field: 'supplier_name', snippet: 'HELIOS INDUSTRIAL PACKAGING GMBH', page: 1, confidence: 0.99 },
          { field: 'total', snippet: 'TOTAL: 184450.00 BDT', page: 1, confidence: 0.98 },
        ],
        overall_confidence: 0.975,
      },
    },
    {
      storedName: 'seed-corrupt.pdf',
      originalName: 'scan_receipt_truncated.pdf',
      lines: [],
      extraction: {
        invoice_number: null,
        invoice_date: null,
        supplier_name: null,
        customer_name: null,
        subtotal: null,
        tax: null,
        total: null,
        currency: null,
        line_items: [],
        field_evidence: [],
        overall_confidence: null,
      },
      corrupt: true,
    },
  ];

  const createdPdfIds: string[] = [];

  for (const spec of docsSpec) {
    const filePath = resolveSafeUploadPath(spec.storedName);
    if (spec.corrupt) {
      fs.writeFileSync(filePath, Buffer.from('CORRUPT_HEADER_NOT_A_PDF_BYTES_000'));
    } else {
      await createRealInvoicePdf(filePath, spec.lines);
    }
    const stat = fs.statSync(filePath);
    const sha = computeSha256(filePath);

    const doc = insertDocument({
      filename: spec.storedName,
      original_name: spec.originalName,
      file_type: 'pdf',
      mime_type: MIME_BY_TYPE.pdf,
      file_size: stat.size,
      sha256: sha,
      status: spec.corrupt ? 'failed' : 'processing',
      error_code: spec.corrupt ? 'CORRUPTED_PDF' : null,
      error_message: spec.corrupt
        ? 'File does not contain a valid PDF header (%PDF-). The file appears corrupted or mislabeled.'
        : null,
      uploaded_by: 'Workspace Seed',
      doc_category: 'invoice',
    });

    const job = createProcessingJob(doc.id, 3);
    if (spec.corrupt) {
      updateProcessingJob(job.id, {
        status: 'failed',
        stage: 'File Integrity Check Failed',
        progress: 5,
        attempts: 1,
        error_message: doc.error_message,
        started_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
        duration_ms: 8,
      });
      addAuditLog('document.rejected', 'document', doc.id, 'Integrity Scanner', 'admin', {
        filename: doc.original_name,
        error_code: 'CORRUPTED_PDF',
      });
      continue;
    }

    const t0 = Date.now();
    const parsed = await parsePdfChunked(filePath);
    replaceDocumentPages(doc.id, parsed.pages);
    const withBboxes = attachRealPdfEvidenceBboxes(spec.extraction, parsed.lineBoxes);
    upsertExtractionResult({
      document_id: doc.id,
      ...withBboxes,
      spreadsheet_records: [],
      model_used: 'seed-verified-fixture',
      raw_response_json: JSON.stringify(withBboxes),
      chunks_processed: 1,
    });

    const rawText = parsed.pages.map((p) => p.raw_text).join('\n\n');
    await runValidationAndSave(doc.id, withBboxes, { rawText });
    const elapsed = Date.now() - t0;

    updateDocument(doc.id, {
      page_count: parsed.pageCount,
      extraction_method: 'pdf_native_parser (seed fixture)',
      processing_time_ms: elapsed,
    });
    updateProcessingJob(job.id, {
      status: 'completed',
      stage: 'Completed',
      progress: 100,
      attempts: 1,
      started_at: new Date(t0).toISOString(),
      completed_at: new Date().toISOString(),
      duration_ms: elapsed,
    });
    createdPdfIds.push(doc.id);
  }

  // Create real multi-sheet XLSX invoice ledger (BDT)
  const xlsxName = 'seed-ap-ledger-q4.xlsx';
  const xlsxPath = resolveSafeUploadPath(xlsxName);
  const wb = XLSX.utils.book_new();
  const q4Rows = [
    {
      Invoice_Number: 'INV-2026-1042',
      Invoice_Date: '2026-11-18',
      Supplier_Name: 'Northwind Cloud Infrastructure LLC',
      Customer_Name: 'Meridian Logistics Corp',
      Subtotal: 350000.0,
      Tax: 28000.0,
      Total: 378000.0,
      Currency: 'BDT',
    },
    {
      Invoice_Number: 'INV-2026-2088',
      Invoice_Date: '2026-12-02',
      Supplier_Name: 'Kestrel Global Freight Ltd',
      Customer_Name: 'Meridian Logistics Corp',
      Subtotal: 190000.0,
      Tax: 0.0,
      Total: 190000.0, // Intentional 5,000 BDT mismatch against PDF (195,000.00)
      Currency: 'BDT',
    },
    {
      Invoice_Number: 'INV-2026-3105',
      Invoice_Date: '2026-12-10',
      Supplier_Name: 'Helios Industrial Packaging GmbH',
      Customer_Name: 'Meridian Logistics Corp',
      Subtotal: 155000.0,
      Tax: 29450.0,
      Total: 184450.0,
      Currency: 'BDT',
    },
    {
      Invoice_Number: 'INV-2026-4410',
      Invoice_Date: '2026-12-15',
      Supplier_Name: 'Boreal Security Systems',
      Customer_Name: 'Meridian Logistics Corp',
      Subtotal: 89000.0,
      Tax: 7120.0,
      Total: 96120.0,
      Currency: 'BDT',
    },
  ];
  const notesRows = [
    { Sheet_Note: 'Q4 AP Ledger Export (BDT)', Owner: 'Accounts Payable', Currency: 'BDT' },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(q4Rows), 'Q4_Invoices');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(notesRows), 'Notes');
  fs.writeFileSync(xlsxPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));

  const xlsxStat = fs.statSync(xlsxPath);
  const xlsxDoc = insertDocument({
    filename: xlsxName,
    original_name: 'Q4_AP_Reconciliation_Ledger.xlsx',
    file_type: 'xlsx',
    mime_type: MIME_BY_TYPE.xlsx,
    file_size: xlsxStat.size,
    sha256: computeSha256(xlsxPath),
    status: 'completed',
    uploaded_by: 'Workspace Seed',
    doc_category: 'spreadsheet',
  });
  const xlsxT0 = Date.now();
  const parsedXlsx = parseExcelWorkbook(xlsxPath);
  replaceDocumentPages(xlsxDoc.id, parsedXlsx.pages);
  upsertExtractionResult({
    document_id: xlsxDoc.id,
    invoice_number: `${parsedXlsx.records.length} ledger rows`,
    invoice_date: '2026-11-18',
    supplier_name: '4 suppliers',
    customer_name: 'Meridian Logistics Corp',
    subtotal: 784000,
    tax: 64570,
    total: 848570,
    currency: 'BDT',
    overall_confidence: 1.0,
    field_evidence: [],
    line_items: parsedXlsx.records.map((r) => ({
      description: `${r.sheet_name} row ${r.row_index}: ${r.invoice_number} — ${r.supplier_name}`,
      quantity: 1,
      unit_price: r.total,
      amount: r.total,
      currency: r.currency,
      source_page: 1,
      confidence: 1.0,
    })),
    spreadsheet_records: parsedXlsx.records,
    model_used: 'deterministic-spreadsheet',
    raw_response_json: JSON.stringify({ sheet_count: parsedXlsx.sheetCount, records: parsedXlsx.records.length }),
    chunks_processed: parsedXlsx.sheetCount,
  });
  updateDocument(xlsxDoc.id, {
    page_count: parsedXlsx.sheetCount,
    sheet_count: parsedXlsx.sheetCount,
    extraction_method: 'excel_multisheet_parser',
    processing_time_ms: Date.now() - xlsxT0,
  });
  const xlsxJob = createProcessingJob(xlsxDoc.id, 3);
  updateProcessingJob(xlsxJob.id, {
    status: 'completed',
    stage: 'Completed',
    progress: 100,
    attempts: 1,
    started_at: new Date(xlsxT0).toISOString(),
    completed_at: new Date().toISOString(),
    duration_ms: Date.now() - xlsxT0,
  });

  // Create real CSV vendor export (BDT)
  const csvName = 'seed-vendor-batch.csv';
  const csvPath = resolveSafeUploadPath(csvName);
  const csvContent = [
    'invoice_number,invoice_date,supplier_name,customer_name,subtotal,tax,total,currency',
    'INV-2026-1042,2026-11-18,Northwind Cloud Infrastructure LLC,Meridian Logistics Corp,350000.00,28000.00,378000.00,BDT',
    'INV-2026-3105,2026-12-10,Helios Industrial Packaging GmbH,Meridian Logistics Corp,155000.00,29450.00,184450.00,BDT',
  ].join('\n');
  fs.writeFileSync(csvPath, csvContent, 'utf8');
  const csvStat = fs.statSync(csvPath);
  const csvDoc = insertDocument({
    filename: csvName,
    original_name: 'December_Vendor_Batch.csv',
    file_type: 'csv',
    mime_type: MIME_BY_TYPE.csv,
    file_size: csvStat.size,
    sha256: computeSha256(csvPath),
    status: 'completed',
    uploaded_by: 'Workspace Seed',
    doc_category: 'spreadsheet',
  });
  const csvParsed = parseCsvFile(csvPath);
  replaceDocumentPages(csvDoc.id, csvParsed.pages);
  upsertExtractionResult({
    document_id: csvDoc.id,
    invoice_number: '2 CSV rows',
    invoice_date: '2026-11-18',
    supplier_name: '2 suppliers',
    customer_name: 'Meridian Logistics Corp',
    subtotal: 505000,
    tax: 57450,
    total: 562450,
    currency: 'BDT',
    overall_confidence: 1.0,
    field_evidence: [],
    line_items: csvParsed.records.map((r) => ({
      description: `Row ${r.row_index}: ${r.invoice_number} — ${r.supplier_name}`,
      quantity: 1,
      unit_price: r.total,
      amount: r.total,
      currency: r.currency,
      source_page: 1,
      confidence: 1.0,
    })),
    spreadsheet_records: csvParsed.records,
    model_used: 'deterministic-csv',
    raw_response_json: JSON.stringify({ record_count: csvParsed.records.length }),
    chunks_processed: 1,
  });
  updateDocument(csvDoc.id, {
    page_count: 1,
    sheet_count: 1,
    extraction_method: 'csv_rfc4180_parser',
    processing_time_ms: 4,
  });

  const inv1 = docsSpec[0].extraction;
  const inv2 = docsSpec[1].extraction;
  const inv3 = docsSpec[2].extraction;
  const inv4 = docsSpec[3].extraction;

  const pdfVsPdf = comparePdfInvoices(
    { document_id: createdPdfIds[0], filename: docsSpec[0].originalName, ...inv1 },
    { document_id: createdPdfIds[1], filename: docsSpec[1].originalName, ...inv2 }
  );
  insertCrossVerification({
    mode: 'pdf_vs_pdf',
    left_document_id: createdPdfIds[0],
    left_filename: docsSpec[0].originalName,
    right_document_id: createdPdfIds[1],
    right_filename: docsSpec[1].originalName,
    summary_status: pdfVsPdf.summary_status,
    match_count: pdfVsPdf.match_count,
    mismatch_count: pdfVsPdf.mismatch_count,
    missing_count: pdfVsPdf.missing_count,
    field_comparisons: pdfVsPdf.field_comparisons,
    record_matches: [],
    created_by: 'Workspace Seed',
  });

  const pdfVsSheet = compareInvoicesAgainstSpreadsheet(
    [
      { document_id: createdPdfIds[0], filename: docsSpec[0].originalName, ...inv1 },
      { document_id: createdPdfIds[2], filename: docsSpec[2].originalName, ...inv3 },
      { document_id: createdPdfIds[3], filename: docsSpec[3].originalName, ...inv4 },
    ],
    parsedXlsx.records
  );
  insertCrossVerification({
    mode: 'pdf_vs_spreadsheet',
    left_document_id: 'all-pdfs',
    left_filename: '3 Extracted PDFs',
    right_document_id: xlsxDoc.id,
    right_filename: xlsxDoc.original_name,
    summary_status: pdfVsSheet.summary_status,
    match_count: pdfVsSheet.match_count,
    mismatch_count: pdfVsSheet.mismatch_count,
    missing_count: pdfVsSheet.missing_count,
    field_comparisons: [],
    record_matches: pdfVsSheet.record_matches,
    created_by: 'Workspace Seed',
  });

  addCorrectionHistory({
    document_id: createdPdfIds[0],
    field_name: 'customer_name',
    old_value: 'Meridian Logistics',
    new_value: 'Meridian Logistics Corp',
    reason: 'Normalized legal entity suffix to match AP vendor master.',
    corrected_by: 'Workspace Reviewer',
    role: 'admin',
  });

  addAuditLog('workspace.seeded', 'system', null, 'System', 'admin', {
    pdf_fixtures: 4,
    corrupted_fixture: 1,
    spreadsheet_fixtures: 2,
    demo_currency: 'BDT',
  });
}

/**
 * Idempotently appends synthetic clearly labeled DEMO fixtures in BDT demonstrating:
 * - 3-Way Match (PO + Delivery Note/GRN + Invoice with real line-item qty discrepancy)
 * - Real PDF line bounding boxes via pdfjs-dist
 * - Approval workflow states (approved locked doc + pending_approval doc + history)
 * - PO Number & Due Date tracking for AP Aging & Due-Date Reminders
 * Preserves all existing workspace records untouched.
 */
export async function ensureExtendedFeatureDemoRecords(): Promise<void> {
  const db = getDb();

  const specs: Array<{
    storedName: string;
    originalName: string;
    docCategory: DocumentCategory;
    approvalStatus: ApprovalStatus;
    lines: string[];
    extraction: ExtractedInvoice;
  }> = [
    {
      storedName: 'demo-ext-po-9001.pdf',
      originalName: 'DEMO_PO_Kestrel_2026_9001.pdf',
      docCategory: 'purchase_order',
      approvalStatus: 'approved',
      lines: [
        'KESTREL GLOBAL FREIGHT LTD — PURCHASE ORDER',
        'PO Number: PO-2026-9001',
        'Reference ID: PO-2026-9001',
        'Order Date: 2026-11-22',
        'Buyer: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Ocean Container Freight 40ft | Qty: 2 | Unit: 75000.00 | Amount: 150000.00',
        'Line Item 2: Heavy Pallet Packaging Kits | Qty: 10 | Unit: 9000.00 | Amount: 90000.00',
        '------------------------------------------------------------',
        'Subtotal: 240000.00',
        'Tax (0%): 0.00',
        'TOTAL: 240000.00 BDT',
      ],
      extraction: {
        invoice_number: 'PO-2026-9001',
        po_number: 'PO-2026-9001',
        invoice_date: '2026-11-22',
        due_date: null,
        supplier_name: 'Kestrel Global Freight Ltd',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 240000,
        tax: 0,
        total: 240000,
        currency: 'BDT',
        line_items: [
          { description: 'Ocean Container Freight 40ft', quantity: 2, unit_price: 75000, amount: 150000, currency: 'BDT', source_page: 1, confidence: 0.99 },
          { description: 'Heavy Pallet Packaging Kits', quantity: 10, unit_price: 9000, amount: 90000, currency: 'BDT', source_page: 1, confidence: 0.98 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'PO Number: PO-2026-9001', page: 1, confidence: 0.99 },
          { field: 'po_number', snippet: 'PO Number: PO-2026-9001', page: 1, confidence: 0.99 },
          { field: 'supplier_name', snippet: 'KESTREL GLOBAL FREIGHT LTD', page: 1, confidence: 0.99 },
          { field: 'invoice_date', snippet: 'Order Date: 2026-11-22', page: 1, confidence: 0.98 },
          { field: 'total', snippet: 'TOTAL: 240000.00 BDT', page: 1, confidence: 0.99 },
        ],
        overall_confidence: 0.985,
      },
    },
    {
      storedName: 'demo-ext-grn-9001.pdf',
      originalName: 'DEMO_GRN_Kestrel_2026_9001.pdf',
      docCategory: 'delivery_note',
      approvalStatus: 'approved',
      lines: [
        'KESTREL GLOBAL FREIGHT LTD — DELIVERY NOTE (GRN)',
        'GRN Number: GRN-2026-9001',
        'PO Number: PO-2026-9001',
        'Delivery Date: 2026-11-27',
        'Received By: Meridian Logistics Corp Warehouse B',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Ocean Container Freight 40ft | Qty Delivered: 2 | Unit: 75000.00 | Amount: 150000.00',
        'Line Item 2: Heavy Pallet Packaging Kits | Qty Delivered: 8 | Unit: 9000.00 | Amount: 72000.00',
        '------------------------------------------------------------',
        'Subtotal Received: 222000.00',
        'Tax (0%): 0.00',
        'TOTAL RECEIVED: 222000.00 BDT',
      ],
      extraction: {
        invoice_number: 'GRN-2026-9001',
        po_number: 'PO-2026-9001',
        invoice_date: '2026-11-27',
        due_date: null,
        supplier_name: 'Kestrel Global Freight Ltd',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 222000,
        tax: 0,
        total: 222000,
        currency: 'BDT',
        line_items: [
          { description: 'Ocean Container Freight 40ft', quantity: 2, unit_price: 75000, amount: 150000, currency: 'BDT', source_page: 1, confidence: 0.99 },
          { description: 'Heavy Pallet Packaging Kits', quantity: 8, unit_price: 9000, amount: 72000, currency: 'BDT', source_page: 1, confidence: 0.98 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'GRN Number: GRN-2026-9001', page: 1, confidence: 0.99 },
          { field: 'po_number', snippet: 'PO Number: PO-2026-9001', page: 1, confidence: 0.99 },
          { field: 'supplier_name', snippet: 'KESTREL GLOBAL FREIGHT LTD', page: 1, confidence: 0.98 },
          { field: 'total', snippet: 'TOTAL RECEIVED: 222000.00 BDT', page: 1, confidence: 0.99 },
        ],
        overall_confidence: 0.98,
      },
    },
    {
      storedName: 'demo-ext-inv-9001.pdf',
      originalName: 'DEMO_INV_Kestrel_2026_9001.pdf',
      docCategory: 'invoice',
      approvalStatus: 'pending_approval',
      lines: [
        'KESTREL GLOBAL FREIGHT LTD',
        'INVOICE #: INV-2026-9001',
        'PO Number: PO-2026-9001',
        'Invoice Date: 2026-11-28',
        'Due Date: 2026-12-05',
        'Bill To: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Ocean Container Freight 40ft | Qty: 2 | Unit: 75000.00 | Amount: 150000.00',
        'Line Item 2: Heavy Pallet Packaging Kits | Qty: 10 | Unit: 9000.00 | Amount: 90000.00',
        '------------------------------------------------------------',
        'Subtotal: 240000.00',
        'Tax (0%): 0.00',
        'TOTAL: 240000.00 BDT',
      ],
      extraction: {
        invoice_number: 'INV-2026-9001',
        po_number: 'PO-2026-9001',
        invoice_date: '2026-11-28',
        due_date: '2026-12-05',
        supplier_name: 'Kestrel Global Freight Ltd',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 240000,
        tax: 0,
        total: 240000,
        currency: 'BDT',
        line_items: [
          { description: 'Ocean Container Freight 40ft', quantity: 2, unit_price: 75000, amount: 150000, currency: 'BDT', source_page: 1, confidence: 0.99 },
          { description: 'Heavy Pallet Packaging Kits', quantity: 10, unit_price: 9000, amount: 90000, currency: 'BDT', source_page: 1, confidence: 0.98 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'INVOICE #: INV-2026-9001', page: 1, confidence: 0.99 },
          { field: 'po_number', snippet: 'PO Number: PO-2026-9001', page: 1, confidence: 0.99 },
          { field: 'invoice_date', snippet: 'Invoice Date: 2026-11-28', page: 1, confidence: 0.98 },
          { field: 'due_date', snippet: 'Due Date: 2026-12-05', page: 1, confidence: 0.98 },
          { field: 'supplier_name', snippet: 'KESTREL GLOBAL FREIGHT LTD', page: 1, confidence: 0.99 },
          { field: 'customer_name', snippet: 'Bill To: Meridian Logistics Corp', page: 1, confidence: 0.98 },
          { field: 'subtotal', snippet: 'Subtotal: 240000.00', page: 1, confidence: 0.99 },
          { field: 'tax', snippet: 'Tax (0%): 0.00', page: 1, confidence: 0.97 },
          { field: 'total', snippet: 'TOTAL: 240000.00 BDT', page: 1, confidence: 0.99 },
          { field: 'currency', snippet: 'Currency: BDT', page: 1, confidence: 0.99 },
        ],
        overall_confidence: 0.986,
      },
    },
    {
      storedName: 'demo-ext-inv-vanguard.pdf',
      originalName: 'DEMO_INV_Vanguard_Approved_2026.pdf',
      docCategory: 'invoice',
      approvalStatus: 'approved',
      lines: [
        'VANGUARD INDUSTRIAL ROBOTICS INC',
        'INVOICE #: INV-2026-8410',
        'PO Number: PO-2026-7720',
        'Invoice Date: 2026-10-12',
        'Due Date: 2026-11-10',
        'Bill To: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Vision Actuator Maintenance | Qty: 2 | Unit: 100000.00 | Amount: 200000.00',
        'Line Item 2: Firmware Calibration Module | Qty: 1 | Unit: 50000.00 | Amount: 50000.00',
        '------------------------------------------------------------',
        'Subtotal: 250000.00',
        'Tax (6%): 15000.00',
        'TOTAL: 265000.00 BDT',
      ],
      extraction: {
        invoice_number: 'INV-2026-8410',
        po_number: 'PO-2026-7720',
        invoice_date: '2026-10-12',
        due_date: '2026-11-10',
        supplier_name: 'Vanguard Industrial Robotics Inc',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 250000,
        tax: 15000,
        total: 265000,
        currency: 'BDT',
        line_items: [
          { description: 'Vision Actuator Maintenance', quantity: 2, unit_price: 100000, amount: 200000, currency: 'BDT', source_page: 1, confidence: 0.99 },
          { description: 'Firmware Calibration Module', quantity: 1, unit_price: 50000, amount: 50000, currency: 'BDT', source_page: 1, confidence: 0.98 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'INVOICE #: INV-2026-8410', page: 1, confidence: 0.99 },
          { field: 'po_number', snippet: 'PO Number: PO-2026-7720', page: 1, confidence: 0.98 },
          { field: 'invoice_date', snippet: 'Invoice Date: 2026-10-12', page: 1, confidence: 0.99 },
          { field: 'due_date', snippet: 'Due Date: 2026-11-10', page: 1, confidence: 0.98 },
          { field: 'supplier_name', snippet: 'VANGUARD INDUSTRIAL ROBOTICS INC', page: 1, confidence: 0.99 },
          { field: 'subtotal', snippet: 'Subtotal: 250000.00', page: 1, confidence: 0.99 },
          { field: 'tax', snippet: 'Tax (6%): 15000.00', page: 1, confidence: 0.98 },
          { field: 'total', snippet: 'TOTAL: 265000.00 BDT', page: 1, confidence: 0.99 },
        ],
        overall_confidence: 0.988,
      },
    },
    {
      storedName: 'demo-ext-inv-helios-upcoming.pdf',
      originalName: 'DEMO_INV_Helios_Upcoming_2027.pdf',
      docCategory: 'invoice',
      approvalStatus: 'draft',
      lines: [
        'HELIOS INDUSTRIAL PACKAGING GMBH',
        'INVOICE #: INV-2026-9920',
        'Invoice Date: 2026-12-20',
        'Due Date: 2027-01-12',
        'Bill To: Meridian Logistics Corp',
        'Currency: BDT',
        '------------------------------------------------------------',
        'Line Item 1: Reinforced Export Crates | Qty: 20 | Unit: 5000.00 | Amount: 100000.00',
        '------------------------------------------------------------',
        'Subtotal: 100000.00',
        'Tax (18.8%): 18800.00',
        'TOTAL: 118800.00 BDT',
      ],
      extraction: {
        invoice_number: 'INV-2026-9920',
        po_number: null,
        invoice_date: '2026-12-20',
        due_date: '2027-01-12',
        supplier_name: 'Helios Industrial Packaging GmbH',
        customer_name: 'Meridian Logistics Corp',
        subtotal: 100000,
        tax: 18800,
        total: 118800,
        currency: 'BDT',
        line_items: [
          { description: 'Reinforced Export Crates', quantity: 20, unit_price: 5000, amount: 100000, currency: 'BDT', source_page: 1, confidence: 0.99 },
        ],
        field_evidence: [
          { field: 'invoice_number', snippet: 'INVOICE #: INV-2026-9920', page: 1, confidence: 0.99 },
          { field: 'due_date', snippet: 'Due Date: 2027-01-12', page: 1, confidence: 0.98 },
          { field: 'supplier_name', snippet: 'HELIOS INDUSTRIAL PACKAGING GMBH', page: 1, confidence: 0.99 },
          { field: 'total', snippet: 'TOTAL: 118800.00 BDT', page: 1, confidence: 0.99 },
        ],
        overall_confidence: 0.985,
      },
    },
  ];

  const docIdsByName = new Map<string, string>();

  for (const spec of specs) {
    const existing = db
      .prepare('SELECT id FROM documents WHERE original_name = ? LIMIT 1')
      .get(spec.originalName) as { id: string } | undefined;
    if (existing) {
      docIdsByName.set(spec.originalName, existing.id);
      continue;
    }

    const filePath = resolveSafeUploadPath(spec.storedName);
    await createRealInvoicePdf(filePath, spec.lines);
    const stat = fs.statSync(filePath);
    const sha = computeSha256(filePath);

    const doc = insertDocument({
      filename: spec.storedName,
      original_name: spec.originalName,
      file_type: 'pdf',
      mime_type: MIME_BY_TYPE.pdf,
      file_size: stat.size,
      sha256: sha,
      status: 'processing',
      uploaded_by: 'DEMO Suite',
      doc_category: spec.docCategory,
      approval_status: spec.approvalStatus,
    });

    const job = createProcessingJob(doc.id, 3);
    const t0 = Date.now();
    const parsed = await parsePdfChunked(filePath);
    replaceDocumentPages(doc.id, parsed.pages);

    const withBboxes = attachRealPdfEvidenceBboxes(spec.extraction, parsed.lineBoxes);
    upsertExtractionResult({
      document_id: doc.id,
      ...withBboxes,
      spreadsheet_records: [],
      model_used: 'demo-native-pdf-fixture',
      raw_response_json: JSON.stringify(withBboxes),
      chunks_processed: 1,
    });

    const rawText = parsed.pages.map((p) => p.raw_text).join('\n\n');
    await runValidationAndSave(doc.id, withBboxes, { rawText });
    const elapsed = Date.now() - t0;

    updateDocument(doc.id, {
      page_count: parsed.pageCount,
      extraction_method: 'pdf_native_parser (demo fixture)',
      processing_time_ms: elapsed,
      approval_status: spec.approvalStatus,
      approval_updated_by: spec.approvalStatus === 'draft' ? null : 'Finance Controller (DEMO)',
      approval_updated_at: spec.approvalStatus === 'draft' ? null : new Date().toISOString(),
    });
    updateProcessingJob(job.id, {
      status: 'completed',
      stage: 'Completed',
      progress: 100,
      attempts: 1,
      started_at: new Date(t0).toISOString(),
      completed_at: new Date().toISOString(),
      duration_ms: elapsed,
    });

    if (spec.approvalStatus === 'approved') {
      addApprovalHistory({
        document_id: doc.id,
        from_status: 'pending_approval',
        to_status: 'approved',
        action: 'approve',
        actor: 'Finance Controller (DEMO)',
        role: 'admin',
        comment: 'DEMO synthetic pre-approved invoice locked for immutable audit testing.',
      });
    } else if (spec.approvalStatus === 'pending_approval') {
      addApprovalHistory({
        document_id: doc.id,
        from_status: 'draft',
        to_status: 'pending_approval',
        action: 'submit',
        actor: 'AP Clerk (DEMO)',
        role: 'analyst',
        comment: 'Submitted DEMO Kestrel shipment invoice pending 3-way match review.',
      });
    }

    docIdsByName.set(spec.originalName, doc.id);
  }

  // Idempotently ensure a saved 3-way match comparison exists for DEMO PO + GRN + Invoice
  const existingThreeWay = db
    .prepare("SELECT id FROM cross_verifications WHERE mode = 'three_way_match' LIMIT 1")
    .get() as { id: string } | undefined;

  if (!existingThreeWay) {
    const poId = docIdsByName.get('DEMO_PO_Kestrel_2026_9001.pdf');
    const grnId = docIdsByName.get('DEMO_GRN_Kestrel_2026_9001.pdf');
    const invId = docIdsByName.get('DEMO_INV_Kestrel_2026_9001.pdf');
    if (poId && grnId && invId) {
      const poExt = getExtractionByDocumentId(poId);
      const grnExt = getExtractionByDocumentId(grnId);
      const invExt = getExtractionByDocumentId(invId);
      if (poExt && grnExt && invExt) {
        const res = compareThreeWayDocuments(
          {
            ...poExt,
            document_id: poId,
            filename: 'DEMO_PO_Kestrel_2026_9001.pdf',
          },
          {
            ...grnExt,
            document_id: grnId,
            filename: 'DEMO_GRN_Kestrel_2026_9001.pdf',
          },
          {
            ...invExt,
            document_id: invId,
            filename: 'DEMO_INV_Kestrel_2026_9001.pdf',
          }
        );
        insertCrossVerification({
          mode: 'three_way_match',
          left_document_id: poId,
          left_filename: 'DEMO_PO_Kestrel_2026_9001.pdf',
          right_document_id: grnId,
          right_filename: 'DEMO_GRN_Kestrel_2026_9001.pdf',
          third_document_id: invId,
          third_filename: 'DEMO_INV_Kestrel_2026_9001.pdf',
          summary_status: res.summary_status,
          match_count: res.match_count,
          mismatch_count: res.mismatch_count,
          missing_count: res.missing_count,
          field_comparisons: [],
          record_matches: [],
          three_way_summary: res.three_way_summary,
          created_by: 'DEMO Suite',
        });
      }
    }
  }
}
