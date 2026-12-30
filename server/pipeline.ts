import {
  addAuditLog,
  getDocumentById,
  getDocumentPages,
  getExtractionByDocumentId,
  getSettings,
  listAllExistingInvoices,
  replaceDocumentPages,
  replaceValidationIssues,
  updateDocument,
  upsertDocumentEmbedding,
  upsertExtractionResult,
} from './db';
import { resolveSafeUploadPath } from './fileSecurity';
import {
  attachRealPdfEvidenceBboxes,
  extractSinglePdfPageBuffer,
  isGhostscriptAvailable,
  parseCsvFile,
  parseExcelWorkbook,
  parsePdfChunked,
  PdfParseError,
  preprocessImageForOcr,
  renderPdfPageToPng,
} from './parsers';
import {
  extractStructuredInvoiceFromText,
  generateEmbedding,
  isGeminiConfigured,
  mergeChunkExtractions,
  runPdfPageOcrAndExtract,
  runVisionOcrAndExtract,
} from './gemini';
import { validateInvoiceExtraction } from '../src/lib/validation';
import type { ExtractedInvoice, UserRole } from '../src/lib/types';

export interface PipelineProgress {
  stage: string;
  progress: number;
}

export const NON_RETRYABLE_ERROR_CODES = new Set([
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

export const MAX_SCANNED_OCR_PAGES_PER_JOB = 1000;
export const SCANNED_OCR_BATCH_SIZE = 15;

const FINANCIAL_PAGE_REGEX =
  /\b(invoice|inv\s*#|receipt|bill\s+to|supplier|vendor|subtotal|sub-total|vat|tax|total\s+due|grand\s+total|amount\s+due|qty|unit\s+price)\b/i;

function buildEmbeddingSummaryText(
  filename: string,
  extraction: ExtractedInvoice,
  rawSample: string
): string {
  const parts = [
    `File: ${filename}`,
    extraction.invoice_number ? `Invoice Number: ${extraction.invoice_number}` : '',
    extraction.supplier_name ? `Supplier: ${extraction.supplier_name}` : '',
    extraction.customer_name ? `Customer: ${extraction.customer_name}` : '',
    extraction.invoice_date ? `Date: ${extraction.invoice_date}` : '',
    extraction.currency && extraction.total !== null
      ? `Total: ${extraction.currency} ${extraction.total}`
      : extraction.total !== null
        ? `Total: ${extraction.total}`
        : '',
    extraction.line_items.length > 0
      ? `Items: ${extraction.line_items.map((l) => l.description).filter(Boolean).join(', ')}`
      : '',
    rawSample.slice(0, 2500),
  ];
  return parts.filter(Boolean).join('\n');
}

export async function runValidationAndSave(
  documentId: string,
  extraction: ExtractedInvoice,
  options: { rawText?: string; qualityScore?: number | null } = {}
): Promise<{ needsManualReview: boolean; errorCount: number; warningCount: number }> {
  const settings = getSettings();
  const existingInvoices = listAllExistingInvoices();
  const output = validateInvoiceExtraction(extraction, {
    numericTolerance: settings.numeric_tolerance,
    confidenceThreshold: settings.confidence_threshold,
    qualityScore: options.qualityScore ?? null,
    rawText: options.rawText,
    existingInvoices,
    currentDocumentId: documentId,
  });

  replaceValidationIssues(documentId, output.issues);
  updateDocument(documentId, {
    needs_manual_review: output.needsManualReview,
    status: output.needsManualReview ? 'needs_review' : 'completed',
  });

  return {
    needsManualReview: output.needsManualReview,
    errorCount: output.errorCount,
    warningCount: output.warningCount,
  };
}

export async function generateAndStoreDocumentEmbedding(
  documentId: string,
  filename: string,
  extraction: ExtractedInvoice,
  rawSample: string
): Promise<boolean> {
  if (!isGeminiConfigured()) return false;
  const text = buildEmbeddingSummaryText(filename, extraction, rawSample);
  if (!text.trim()) return false;
  const { vector, model } = await generateEmbedding(text);
  upsertDocumentEmbedding(documentId, model, vector, text);
  return true;
}

async function ocrSinglePdfPage(
  filePath: string,
  filename: string,
  pageNumber: number,
  enablePreprocess: boolean
): Promise<{
  ocrText: string;
  ocrConfidence: number | null;
  extraction: ExtractedInvoice;
  rawJson: string;
  model: string;
  engine: string;
  qualityScore: number | null;
  qualityNotes: string | null;
  durationMs: number;
}> {
  const start = Date.now();
  let gsError: string | null = null;

  // Primary path: Ghostscript page rasterization -> sharp quality scoring/preprocessing -> Gemini Vision OCR
  if (isGhostscriptAvailable()) {
    try {
      const renderedPng = await renderPdfPageToPng(filePath, pageNumber, 200);
      const preprocessed = await preprocessImageForOcr(renderedPng, enablePreprocess);
      const res = await runVisionOcrAndExtract(
        preprocessed.pngBuffer.toString('base64'),
        preprocessed.mimeType,
        filename,
        { pageNumber }
      );
      return {
        ocrText: res.ocrText,
        ocrConfidence: res.ocrConfidence,
        extraction: res.extraction,
        rawJson: res.rawJson,
        model: res.model,
        engine: `ghostscript+sharp+${res.model}`,
        qualityScore: preprocessed.qualityScore,
        qualityNotes: `p.${pageNumber}: ${preprocessed.qualityNotes} Applied: ${preprocessed.preprocessingApplied.join(', ')}.`,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      gsError = err instanceof Error ? err.message : String(err);
    }
  }

  // Secondary fallback: pure-JS pdf-lib single-page split -> Gemini document OCR
  try {
    const singlePageBuf = await extractSinglePdfPageBuffer(filePath, pageNumber);
    const res = await runPdfPageOcrAndExtract(
      singlePageBuf.toString('base64'),
      filename,
      pageNumber
    );
    const fallbackNote = gsError
      ? `p.${pageNumber}: Used pure-JS pdf-lib fallback (Ghostscript error: ${gsError.slice(0, 120)}).`
      : `p.${pageNumber}: Used pure-JS pdf-lib document OCR (Ghostscript unavailable).`;
    return {
      ocrText: res.ocrText,
      ocrConfidence: res.ocrConfidence,
      extraction: res.extraction,
      rawJson: res.rawJson,
      model: res.model,
      engine: `pdflib+${res.model}`,
      qualityScore: null,
      qualityNotes: fallbackNote,
      durationMs: Date.now() - start,
    };
  } catch (fallbackErr) {
    const fbMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
    throw new Error(
      `OCR failed for page ${pageNumber}. ${gsError ? `Ghostscript path: ${gsError}. ` : ''}Fallback path: ${fbMsg}`
    );
  }
}

/**
 * Full 12-stage extraction pipeline for PDF (digital, scanned, mixed, ~1000 pages),
 * JPG, PNG, TIFF, XLSX, XLS, and CSV.
 */
export async function processDocumentPipeline(
  documentId: string,
  actor = 'Pipeline Worker',
  role: UserRole = 'admin',
  onProgress?: (p: PipelineProgress) => void
): Promise<void> {
  const startedAt = Date.now();
  const doc = getDocumentById(documentId);
  if (!doc) {
    throw new Error(`Document ${documentId} not found.`);
  }

  // Reject already-flagged integrity/encryption errors from blind retry unless re-uploaded
  if (doc.error_code && NON_RETRYABLE_ERROR_CODES.has(doc.error_code)) {
    throw new Error(doc.error_message || `File failed integrity check (${doc.error_code}). Please upload a valid file.`);
  }

  const settings = getSettings();
  const filePath = resolveSafeUploadPath(doc.filename);

  updateDocument(documentId, {
    status: 'processing',
    error_message: null,
    error_code: null,
  });

  onProgress?.({ stage: 'Inspecting document format', progress: 8 });

  let extraction: ExtractedInvoice = {
    invoice_number: null,
    po_number: null,
    invoice_date: null,
    due_date: null,
    supplier_name: null,
    customer_name: null,
    subtotal: null,
    tax: null,
    total: null,
    currency: null,
    line_items: [],
    field_evidence: [],
    overall_confidence: null,
  };
  let spreadsheetRecords: import('../src/lib/types').SpreadsheetRecord[] = [];
  let modelUsed: string | null = null;
  let rawResponseJson: string | null = null;
  let chunksProcessed = 0;
  let extractionMethod = 'native_pdf';
  let qualityScore: number | null = null;
  let qualityNotes: string | null = null;
  let rawCombinedForValidation = '';

  if (doc.file_type === 'pdf') {
    onProgress?.({ stage: 'Extracting PDF pages in bounded batches', progress: 18 });
    let parsed: Awaited<ReturnType<typeof parsePdfChunked>>;
    try {
      parsed = await parsePdfChunked(filePath, {
        batchSize: Math.max(settings.pdf_chunk_pages, 5),
        onProgress: (curr, total) => {
          const pct = 18 + Math.round((curr / Math.max(total, 1)) * 22);
          onProgress?.({
            stage: `Parsed page ${curr} of ${total}`,
            progress: Math.min(pct, 40),
          });
        },
      });
    } catch (err) {
      if (err instanceof PdfParseError) {
        updateDocument(documentId, {
          error_code: err.code,
          error_message: err.message,
        });
      }
      throw err;
    }

    updateDocument(documentId, { page_count: parsed.pageCount });

    const nativePages = parsed.pages.filter((p) => !p.is_scanned && p.raw_text.length > 0);
    const scannedPages = parsed.pages.filter((p) => p.is_scanned);
    const chunkEntries: Array<{ startPage: number; extraction: ExtractedInvoice; rawJson: string }> = [];
    const ocrQualityNotes: string[] = [];
    const ocrQualityScores: number[] = [];
    const ocrEnginesUsed = new Set<string>();
    let ocrPagesProcessed = 0;
    let ocrPagesFailed = 0;
    let ocrSkippedForCap = 0;

    // 1. Run OCR on scanned pages in sequential batches (never dumps 1,000 pages into LLM at once)
    if (scannedPages.length > 0) {
      if (!isGeminiConfigured()) {
        replaceDocumentPages(documentId, parsed.pages);
        throw new Error(
          `Detected ${scannedPages.length} scanned page(s) in this PDF, but GEMINI_API_KEY is not configured for server-side Vision OCR.`
        );
      }

      const pagesToOcr = scannedPages.slice(0, MAX_SCANNED_OCR_PAGES_PER_JOB);
      ocrSkippedForCap = Math.max(0, scannedPages.length - pagesToOcr.length);
      const totalBatches = Math.ceil(pagesToOcr.length / SCANNED_OCR_BATCH_SIZE);

      // Sequential 15-page batches: up to 1000 scanned pages/job, one page in
      // memory at a time; large jobs take longer and use more API quota.
      for (let batchStart = 0; batchStart < pagesToOcr.length; batchStart += SCANNED_OCR_BATCH_SIZE) {
       const batch = pagesToOcr.slice(batchStart, batchStart + SCANNED_OCR_BATCH_SIZE);
       const batchNo = Math.floor(batchStart / SCANNED_OCR_BATCH_SIZE) + 1;
       for (let j = 0; j < batch.length; j++) {
        const i = batchStart + j;
        const targetPage = pagesToOcr[i];
        const ocrPct = 42 + Math.round(((i + 0.5) / pagesToOcr.length) * 26);
        onProgress?.({
          stage: `OCR batch ${batchNo}/${totalBatches} · scanned page ${i + 1}/${pagesToOcr.length} (PDF p.${targetPage.page_number})`,
          progress: Math.min(ocrPct, 68),
        });

        try {
          const ocrRes = await ocrSinglePdfPage(
            filePath,
            doc.original_name,
            targetPage.page_number,
            settings.ocr_preprocess_enabled
          );

          targetPage.raw_text = ocrRes.ocrText;
          targetPage.extraction_source = 'ocr_gemini';
          targetPage.is_scanned = true;
          targetPage.confidence = ocrRes.ocrConfidence;
          targetPage.ocr_engine = ocrRes.engine;
          targetPage.processing_time_ms = ocrRes.durationMs;

          chunkEntries.push({
            startPage: targetPage.page_number,
            extraction: ocrRes.extraction,
            rawJson: ocrRes.rawJson,
          });
          modelUsed = ocrRes.model;
          ocrEnginesUsed.add(ocrRes.engine);
          chunksProcessed++;
          ocrPagesProcessed++;

          if (ocrRes.qualityScore !== null) ocrQualityScores.push(ocrRes.qualityScore);
          if (ocrRes.qualityNotes) ocrQualityNotes.push(ocrRes.qualityNotes);
        } catch (pageErr) {
          ocrPagesFailed++;
          const msg = pageErr instanceof Error ? pageErr.message : String(pageErr);
          targetPage.raw_text = '';
          targetPage.extraction_source = 'none';
          targetPage.confidence = 0;
          targetPage.ocr_engine = 'ocr_failed';
          ocrQualityNotes.push(`p.${targetPage.page_number} OCR error: ${msg}`);
        }

       }
        // Persist per batch so UI shows progress without rewriting every page
        replaceDocumentPages(documentId, parsed.pages);
      }

      if (ocrSkippedForCap > 0) {
        ocrQualityNotes.push(
          `OCR limit reached: processed first ${MAX_SCANNED_OCR_PAGES_PER_JOB} of ${scannedPages.length} scanned pages in ${SCANNED_OCR_BATCH_SIZE}-page batches; ${ocrSkippedForCap} page(s) beyond the 1000-page job limit were not OCR'd.`
        );
      }

      if (ocrQualityScores.length > 0) {
        qualityScore =
          Math.round((ocrQualityScores.reduce((s, n) => s + n, 0) / ocrQualityScores.length) * 100) /
          100;
      }
      if (ocrQualityNotes.length > 0) {
        qualityNotes = ocrQualityNotes.join(' ');
      }
      if (qualityScore !== null || qualityNotes !== null) {
        updateDocument(documentId, {
          quality_score: qualityScore,
          quality_notes: qualityNotes,
        });
      }
    }

    // Persist final page records (native + OCR)
    replaceDocumentPages(documentId, parsed.pages);

    // If all pages were scanned and every OCR attempt failed, fail cleanly with actionable reason
    if (nativePages.length === 0 && ocrPagesProcessed === 0) {
      throw new Error(
        ocrQualityNotes.length > 0
          ? `Scanned PDF OCR failed on all ${scannedPages.length} page(s). ${ocrQualityNotes[0]}`
          : `All ${parsed.pageCount} page(s) in this PDF contain no extractable text.`
      );
    }

    // 2. Extract structured fields from digital text pages (bounded for ~1000-page PDFs)
    if (nativePages.length > 0) {
      if (!isGeminiConfigured()) {
        throw new Error(
          'GEMINI_API_KEY is not configured. Structured AI extraction requires a server-side Gemini API key.'
        );
      }

      const candidatePages =
        parsed.pageCount > 10
          ? nativePages.filter((p) => FINANCIAL_PAGE_REGEX.test(p.raw_text))
          : nativePages;

      const pagesToExtract = (candidatePages.length > 0 ? candidatePages : nativePages).slice(0, 30);
      const chunkSize = Math.max(1, Math.min(settings.pdf_chunk_pages, 8));
      const chunks: Array<{ startPage: number; text: string; label: string }> = [];

      for (let i = 0; i < pagesToExtract.length; i += chunkSize) {
        const slice = pagesToExtract.slice(i, i + chunkSize);
        const label =
          slice.length === 1
            ? `Page ${slice[0].page_number}`
            : `Pages ${slice[0].page_number}–${slice[slice.length - 1].page_number}`;
        const text = slice.map((p) => `--- PAGE ${p.page_number} ---\n${p.raw_text}`).join('\n\n');
        chunks.push({ startPage: slice[0].page_number, text, label });
      }

      const maxChunks = 6;
      const boundedChunks = chunks.slice(0, maxChunks);

      for (let i = 0; i < boundedChunks.length; i++) {
        onProgress?.({
          stage: `Extracting structured fields (chunk ${i + 1}/${boundedChunks.length}: ${boundedChunks[i].label})`,
          progress: 68 + Math.round(((i + 1) / boundedChunks.length) * 12),
        });

        const res = await extractStructuredInvoiceFromText(boundedChunks[i].text, {
          filename: doc.original_name,
          chunkIndex: i,
          totalChunks: boundedChunks.length,
          pageRangeLabel: boundedChunks[i].label,
        });
        chunkEntries.push({
          startPage: boundedChunks[i].startPage,
          extraction: res.extraction,
          rawJson: res.rawJson,
        });
        modelUsed = res.model;
        chunksProcessed++;
      }
    }

    const combinedPagesWithText = parsed.pages.filter((p) => p.raw_text.length > 0);
    rawCombinedForValidation = combinedPagesWithText
      .slice(0, 12)
      .map((p) => p.raw_text)
      .join('\n\n');

    // Merge chunks in true page order so headers come from earliest pages and totals from final pages
    chunkEntries.sort((a, b) => a.startPage - b.startPage);
    const orderedExtractions = chunkEntries.map((c) => c.extraction);
    const orderedRawResponses = chunkEntries.map((c) => c.rawJson);

    extraction = attachRealPdfEvidenceBboxes(mergeChunkExtractions(orderedExtractions), parsed.lineBoxes);
    rawResponseJson =
      orderedRawResponses.length === 1
        ? orderedRawResponses[0]
        : JSON.stringify(orderedRawResponses);

    const engineSummary = Array.from(ocrEnginesUsed).join(', ');
    if (nativePages.length === 0 && ocrPagesProcessed > 0) {
      extractionMethod = `pdf_scanned_ocr (${ocrPagesProcessed}/${parsed.pageCount} pages, ${engineSummary || 'ocr'})`;
    } else if (nativePages.length > 0 && ocrPagesProcessed > 0) {
      extractionMethod = `pdf_hybrid_digital_ocr (${nativePages.length} digital + ${ocrPagesProcessed} OCR pages)`;
    } else if (parsed.pageCount > 10) {
      extractionMethod = `pdf_chunked_gemini (${Math.min(nativePages.length, 30)}/${parsed.pageCount} candidate pages)`;
    } else {
      extractionMethod = 'pdf_native_gemini';
    }

    if (ocrPagesFailed > 0 && !qualityNotes?.includes('OCR error')) {
      qualityNotes = [qualityNotes, `${ocrPagesFailed} scanned page(s) could not be OCR'd.`].filter(Boolean).join(' ');
    }
  } else if (doc.file_type === 'jpg' || doc.file_type === 'png' || doc.file_type === 'tiff') {
    onProgress?.({ stage: 'Assessing image quality & preprocessing scan', progress: 25 });
    const img = await preprocessImageForOcr(filePath, settings.ocr_preprocess_enabled);
    qualityScore = img.qualityScore;
    qualityNotes = `${img.qualityNotes} Applied: ${img.preprocessingApplied.join(', ')}.`;
    updateDocument(documentId, {
      page_count: 1,
      quality_score: qualityScore,
      quality_notes: qualityNotes,
    });

    if (!isGeminiConfigured()) {
      throw new Error(
        'GEMINI_API_KEY is not configured. Vision OCR requires a server-side Gemini API key.'
      );
    }

    onProgress?.({ stage: 'Running Gemini Vision OCR & structured extraction', progress: 55 });
    const ocrStart = Date.now();
    const res = await runVisionOcrAndExtract(
      img.pngBuffer.toString('base64'),
      img.mimeType,
      doc.original_name,
      { pageNumber: 1 }
    );
    replaceDocumentPages(documentId, [
      {
        page_number: 1,
        sheet_name: null,
        extraction_source: 'ocr_gemini',
        raw_text: res.ocrText,
        is_scanned: true,
        confidence: res.ocrConfidence,
        ocr_engine: `sharp+${res.model}`,
        processing_time_ms: Date.now() - ocrStart,
      },
    ]);

    extraction = res.extraction;
    rawResponseJson = res.rawJson;
    modelUsed = res.model;
    rawCombinedForValidation = res.ocrText;
    chunksProcessed = 1;
    extractionMethod = `vision_ocr_${doc.file_type}`;
  } else if (doc.file_type === 'xlsx' || doc.file_type === 'xls') {
    onProgress?.({ stage: 'Parsing multi-sheet Excel workbook', progress: 35 });
    const parsed = parseExcelWorkbook(filePath);
    replaceDocumentPages(documentId, parsed.pages);
    updateDocument(documentId, {
      page_count: parsed.sheetCount,
      sheet_count: parsed.sheetCount,
    });
    spreadsheetRecords = parsed.records;
    rawCombinedForValidation = parsed.pages.map((p) => p.raw_text).join('\n\n').slice(0, 6000);
    chunksProcessed = parsed.sheetCount;
    extractionMethod = 'excel_multisheet_parser';
    modelUsed = 'deterministic-spreadsheet';

    // Populate summary fields from first row if single-record sheet, otherwise keep aggregate total
    const first = parsed.records[0];
    const sumTotal = parsed.records.reduce(
      (acc, r) => acc + (typeof r.total === 'number' ? r.total : 0),
      0
    );
    const sumSub = parsed.records.reduce(
      (acc, r) => acc + (typeof r.subtotal === 'number' ? r.subtotal : 0),
      0
    );
    const sumTax = parsed.records.reduce(
      (acc, r) => acc + (typeof r.tax === 'number' ? r.tax : 0),
      0
    );

    if (parsed.records.length === 1 && first) {
      extraction = {
        invoice_number: first.invoice_number,
        invoice_date: first.invoice_date,
        supplier_name: first.supplier_name,
        customer_name: first.customer_name,
        subtotal: first.subtotal,
        tax: first.tax,
        total: first.total,
        currency: first.currency,
        line_items: [],
        field_evidence: [],
        overall_confidence: 1.0,
      };
    } else if (parsed.records.length > 1) {
      extraction = {
        invoice_number: `${parsed.records.length} ledger rows`,
        invoice_date: first?.invoice_date ?? null,
        supplier_name: `${new Set(parsed.records.map((r) => r.supplier_name).filter(Boolean)).size} suppliers`,
        customer_name: first?.customer_name ?? null,
        subtotal: Math.round(sumSub * 100) / 100,
        tax: Math.round(sumTax * 100) / 100,
        total: Math.round(sumTotal * 100) / 100,
        currency: first?.currency ?? null,
        line_items: parsed.records.slice(0, 50).map((r) => ({
          description: `${r.sheet_name} row ${r.row_index}: ${r.invoice_number ?? 'No ID'} — ${r.supplier_name ?? 'Unknown'}`,
          quantity: 1,
          unit_price: r.total,
          amount: r.total,
          currency: r.currency,
          source_page: 1,
          confidence: 1.0,
        })),
        field_evidence: [],
        overall_confidence: 1.0,
      };
    }
    rawResponseJson = JSON.stringify({ sheet_count: parsed.sheetCount, record_count: parsed.records.length });
  } else if (doc.file_type === 'csv') {
    onProgress?.({ stage: 'Parsing CSV ledger records', progress: 35 });
    const parsed = parseCsvFile(filePath);
    replaceDocumentPages(documentId, parsed.pages);
    updateDocument(documentId, {
      page_count: 1,
      sheet_count: 1,
    });
    spreadsheetRecords = parsed.records;
    rawCombinedForValidation = parsed.pages[0]?.raw_text.slice(0, 6000) ?? '';
    chunksProcessed = 1;
    extractionMethod = 'csv_rfc4180_parser';
    modelUsed = 'deterministic-csv';

    const first = parsed.records[0];
    const sumTotal = parsed.records.reduce(
      (acc, r) => acc + (typeof r.total === 'number' ? r.total : 0),
      0
    );
    const sumSub = parsed.records.reduce(
      (acc, r) => acc + (typeof r.subtotal === 'number' ? r.subtotal : 0),
      0
    );
    const sumTax = parsed.records.reduce(
      (acc, r) => acc + (typeof r.tax === 'number' ? r.tax : 0),
      0
    );

    if (parsed.records.length === 1 && first) {
      extraction = {
        invoice_number: first.invoice_number,
        invoice_date: first.invoice_date,
        supplier_name: first.supplier_name,
        customer_name: first.customer_name,
        subtotal: first.subtotal,
        tax: first.tax,
        total: first.total,
        currency: first.currency,
        line_items: [],
        field_evidence: [],
        overall_confidence: 1.0,
      };
    } else if (parsed.records.length > 1) {
      extraction = {
        invoice_number: `${parsed.records.length} CSV rows`,
        invoice_date: first?.invoice_date ?? null,
        supplier_name: `${new Set(parsed.records.map((r) => r.supplier_name).filter(Boolean)).size} suppliers`,
        customer_name: first?.customer_name ?? null,
        subtotal: Math.round(sumSub * 100) / 100,
        tax: Math.round(sumTax * 100) / 100,
        total: Math.round(sumTotal * 100) / 100,
        currency: first?.currency ?? null,
        line_items: parsed.records.slice(0, 50).map((r) => ({
          description: `Row ${r.row_index}: ${r.invoice_number ?? 'No ID'} — ${r.supplier_name ?? 'Unknown'}`,
          quantity: 1,
          unit_price: r.total,
          amount: r.total,
          currency: r.currency,
          source_page: 1,
          confidence: 1.0,
        })),
        field_evidence: [],
        overall_confidence: 1.0,
      };
    }
    rawResponseJson = JSON.stringify({ record_count: parsed.records.length });
  }

  onProgress?.({ stage: 'Saving structured extraction & evidence', progress: 82 });
  upsertExtractionResult({
    document_id: documentId,
    invoice_number: extraction.invoice_number,
    po_number: extraction.po_number ?? null,
    invoice_date: extraction.invoice_date,
    due_date: extraction.due_date ?? null,
    supplier_name: extraction.supplier_name,
    customer_name: extraction.customer_name,
    subtotal: extraction.subtotal,
    tax: extraction.tax,
    total: extraction.total,
    currency: extraction.currency,
    overall_confidence: extraction.overall_confidence,
    field_evidence: extraction.field_evidence,
    line_items: extraction.line_items,
    spreadsheet_records: spreadsheetRecords,
    model_used: modelUsed,
    raw_response_json: rawResponseJson,
    chunks_processed: chunksProcessed,
  });

  // Skip single-invoice math errors on multi-row ledger tables
  onProgress?.({ stage: 'Running deterministic financial validation', progress: 90 });
  if (spreadsheetRecords.length > 1) {
    replaceValidationIssues(documentId, []);
    updateDocument(documentId, {
      needs_manual_review: false,
      status: 'completed',
    });
  } else {
    await runValidationAndSave(documentId, extraction, {
      rawText: rawCombinedForValidation,
      qualityScore,
    });
  }

  if (settings.auto_embed_on_extract && isGeminiConfigured()) {
    onProgress?.({ stage: 'Generating semantic search embedding', progress: 95 });
    try {
      await generateAndStoreDocumentEmbedding(
        documentId,
        doc.original_name,
        extraction,
        rawCombinedForValidation
      );
    } catch {
      // Embedding failure is non-fatal for extraction; user can re-index later in Search/Settings
    }
  }

  const elapsed = Date.now() - startedAt;
  updateDocument(documentId, {
    extraction_method: extractionMethod,
    processing_time_ms: elapsed,
  });

  addAuditLog('document.processed', 'document', documentId, actor, role, {
    filename: doc.original_name,
    extraction_method: extractionMethod,
    processing_time_ms: elapsed,
    model_used: modelUsed,
    chunks_processed: chunksProcessed,
  });

  onProgress?.({ stage: 'Completed', progress: 100 });
}

export async function revalidateDocumentById(documentId: string): Promise<void> {
  const doc = getDocumentById(documentId);
  const ext = getExtractionByDocumentId(documentId);
  if (!doc || !ext) return;
  if (ext.spreadsheet_records.length > 1) return;

  const pages = getDocumentPages(documentId, 5, 0).items;
  const rawText = pages.map((p) => p.raw_text).join('\n\n');

  await runValidationAndSave(
    documentId,
    {
      invoice_number: ext.invoice_number,
      po_number: ext.po_number ?? null,
      invoice_date: ext.invoice_date,
      due_date: ext.due_date ?? null,
      supplier_name: ext.supplier_name,
      customer_name: ext.customer_name,
      subtotal: ext.subtotal,
      tax: ext.tax,
      total: ext.total,
      currency: ext.currency,
      line_items: ext.line_items,
      field_evidence: ext.field_evidence,
      overall_confidence: ext.overall_confidence,
    },
    { rawText, qualityScore: doc.quality_score }
  );
}
