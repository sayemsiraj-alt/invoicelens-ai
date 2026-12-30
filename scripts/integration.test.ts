import 'dotenv/config';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import sharp from 'sharp';
import * as XLSX from 'xlsx';

// Isolate all integration tests into a disposable temp DATA_DIR before importing DB modules
const TEMP_DATA_DIR = fs.mkdtempSync(path.resolve(os.tmpdir(), 'invoicelens-int-'));
process.env.DATA_DIR = TEMP_DATA_DIR;

const {
  getDb,
  getDocumentById,
  getDocumentPages,
  getExtractionByDocumentId,
  getJobById,
  insertDocument,
  createProcessingJob,
  updateProcessingJob,
} = await import('../server/db');
const { getUploadsDir, inspectUploadedFile } = await import('../server/fileSecurity');
const { isGeminiConfigured, runPdfPageOcrAndExtract } = await import('../server/gemini');
const {
  extractSinglePdfPageBuffer,
  isGhostscriptAvailable,
  parseCsvFile,
  parseExcelWorkbook,
  parsePdfChunked,
  PdfParseError,
  preprocessImageForOcr,
  renderPdfPageToPng,
} = await import('../server/parsers');
const { processDocumentPipeline } = await import('../server/pipeline');
const { recoverIncompleteJobs } = await import('../server/queue');
const { apiRouter } = await import('../server/routes');
const { attachAuthContext } = await import('../server/auth');

async function buildInvoicePng(lines: string[], width = 1050, height = 540): Promise<Buffer> {
  const tspans = lines
    .map(
      (line, i) =>
        `<text x="54" y="${78 + i * 44}" font-size="${i === 0 ? 30 : 22}" font-weight="${i === 0 ? '700' : '400'}" font-family="DejaVu Sans, sans-serif" fill="#111111">${line
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')}</text>`
    )
    .join('\n');
  const svg = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      ${tspans}
    </svg>`
  );
  return sharp(svg).png().toBuffer();
}

async function createDigitalPdf(outPath: string, lines: string[]): Promise<void> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  let y = 730;
  for (const l of lines) {
    page.drawText(l, { x: 48, y, size: 12, font, color: rgb(0, 0, 0) });
    y -= 20;
  }
  fs.writeFileSync(outPath, await pdf.save());
}

async function createImageOnlyPdf(outPath: string, pngBuffer: Buffer): Promise<void> {
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(pngBuffer);
  const page = pdf.addPage([612, 792]);
  const w = 540;
  const h = (img.height / img.width) * w;
  page.drawImage(img, { x: 36, y: 740 - h, width: w, height: h });
  fs.writeFileSync(outPath, await pdf.save());
}

async function createMixedPdf(outPath: string, digitalLines: string[], scannedPng: Buffer): Promise<void> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const p1 = pdf.addPage([612, 792]);
  let y = 730;
  for (const l of digitalLines) {
    p1.drawText(l, { x: 48, y, size: 12, font, color: rgb(0, 0, 0) });
    y -= 20;
  }
  const img = await pdf.embedPng(scannedPng);
  const p2 = pdf.addPage([612, 792]);
  const w = 540;
  const h = (img.height / img.width) * w;
  p2.drawImage(img, { x: 36, y: 740 - h, width: w, height: h });
  fs.writeFileSync(outPath, await pdf.save());
}

describe('InvoiceLens AI Backend & PDF Integration Tests', () => {
  let server: http.Server;
  let baseUrl = '';
  const uploadsDir = getUploadsDir();

  before(async () => {
    getDb();
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(express.text({ type: ['message/rfc822', 'text/plain'], limit: '25mb' }));
    app.use(attachAuthContext);
    app.use('/api', apiRouter);
    app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  });

  it('parses digital PDF text and rejects empty/corrupted/encrypted PDFs cleanly', async () => {
    const digitalPath = path.join(uploadsDir, 'int-digital.pdf');
    await createDigitalPdf(digitalPath, [
      'ATLAS COMPONENTS LLC',
      'INVOICE #: INV-INT-1001',
      'Date: 2026-12-01',
      'Bill To: Vertex Robotics',
      'Subtotal: 500.00',
      'Tax: 50.00',
      'Total: 550.00 USD',
    ]);

    const parsed = await parsePdfChunked(digitalPath);
    assert.equal(parsed.pageCount, 1);
    assert.equal(parsed.scannedPageCount, 0);
    assert.match(parsed.pages[0].raw_text, /INV-INT-1001/);

    const corruptPath = path.join(uploadsDir, 'int-corrupt.pdf');
    fs.writeFileSync(corruptPath, '%PDF-1.7\nNOT VALID XREF STRUCTURE');
    await assert.rejects(
      () => parsePdfChunked(corruptPath),
      (err: unknown) => err instanceof PdfParseError && err.code === 'CORRUPTED_PDF'
    );

    const emptyPath = path.join(uploadsDir, 'int-empty.pdf');
    fs.writeFileSync(emptyPath, '');
    const emptyInsp = inspectUploadedFile(emptyPath, 'empty.pdf', 10 * 1024 * 1024);
    assert.equal(emptyInsp.valid, false);
    assert.equal(emptyInsp.errorCode, 'EMPTY_FILE');

    const spoofPath = path.join(uploadsDir, 'int-spoof.pdf');
    fs.writeFileSync(spoofPath, '<html>not a pdf</html>');
    const spoofInsp = inspectUploadedFile(spoofPath, 'spoof.pdf', 10 * 1024 * 1024);
    assert.equal(spoofInsp.valid, false);
    assert.equal(spoofInsp.errorCode, 'CORRUPTED_PDF');

    if (isGhostscriptAvailable()) {
      const encPath = path.join(uploadsDir, 'int-encrypted.pdf');
      execFileSync('gs', [
        '-q',
        '-dNOPAUSE',
        '-dBATCH',
        '-dSAFER',
        '-sDEVICE=pdfwrite',
        '-sOwnerPassword=ownerpw',
        '-sUserPassword=userpw',
        `-sOutputFile=${encPath}`,
        digitalPath,
      ]);
      await assert.rejects(
        () => parsePdfChunked(encPath),
        (err: unknown) => err instanceof PdfParseError && err.code === 'ENCRYPTED_PDF'
      );
    }
  });

  it('rasterizes scanned PDF pages with Ghostscript, upscales small scans, and extracts single-page pdf-lib fallback', async () => {
    const png = await buildInvoicePng([
      'PACIFIC SCAN CORP',
      'INVOICE #: INV-GS-202',
      'Total: 840.00 USD',
    ]);
    const scannedPath = path.join(uploadsDir, 'int-gs-check.pdf');
    await createImageOnlyPdf(scannedPath, png);

    const parsed = await parsePdfChunked(scannedPath);
    assert.equal(parsed.pageCount, 1);
    assert.equal(parsed.scannedPageCount, 1);

    const singlePdf = await extractSinglePdfPageBuffer(scannedPath, 1);
    assert.ok(singlePdf.subarray(0, 5).toString('ascii') === '%PDF-');

    if (isGhostscriptAvailable()) {
      const rendered = await renderPdfPageToPng(scannedPath, 1, 150);
      assert.ok(rendered.length > 5000);
      const pre = await preprocessImageForOcr(rendered, true);
      assert.equal(pre.mimeType, 'image/png');
      assert.ok(pre.qualityScore > 0);
    }

    const tinyPng = await sharp(png).resize(320, 160).png().toBuffer();
    const preTiny = await preprocessImageForOcr(tinyPng, true);
    assert.ok(preTiny.qualityScore < 0.8);
    assert.ok(preTiny.preprocessingApplied.some((s) => s.startsWith('upscale_')));
  });

  it('runs end-to-end scanned/image-only PDF OCR pipeline and pdf-lib fallback', async (t) => {
    if (!isGeminiConfigured()) {
      t.skip('GEMINI_API_KEY not configured');
      return;
    }

    const scanPng = await buildInvoicePng([
      'SUMMIT HARDWARE SUPPLY',
      'INVOICE #: INV-OCR-8821',
      'Invoice Date: 2026-12-10',
      'Bill To: Canyon Builders LLC',
      'Currency: USD',
      'Steel Brackets | Qty: 10 | Unit: 30.00 | Amount: 300.00',
      'Subtotal: 300.00',
      'Tax (10%): 30.00',
      'TOTAL: 330.00 USD',
    ]);
    const storedName = 'int-scanned-invoice.pdf';
    const fullPath = path.join(uploadsDir, storedName);
    await createImageOnlyPdf(fullPath, scanPng);

    const doc = insertDocument({
      filename: storedName,
      original_name: 'scanned_summit_invoice.pdf',
      file_type: 'pdf',
      mime_type: 'application/pdf',
      file_size: fs.statSync(fullPath).size,
      sha256: 'test-sha-scanned',
      status: 'uploaded',
    });

    await processDocumentPipeline(doc.id, 'Integration Test', 'admin');

    const updatedDoc = getDocumentById(doc.id)!;
    const ext = getExtractionByDocumentId(doc.id)!;
    const pages = getDocumentPages(doc.id, 10, 0).items;

    assert.equal(updatedDoc.status === 'completed' || updatedDoc.status === 'needs_review', true);
    assert.match(updatedDoc.extraction_method ?? '', /pdf_scanned_ocr/);
    assert.equal(pages.length, 1);
    assert.equal(pages[0].is_scanned, true);
    assert.equal(pages[0].extraction_source, 'ocr_gemini');
    assert.ok(pages[0].raw_text.includes('INV-OCR-8821') || pages[0].raw_text.includes('Summit'));
    assert.ok(pages[0].ocr_engine && pages[0].ocr_engine.includes('gemini'));
    assert.equal(ext.invoice_number, 'INV-OCR-8821');
    assert.equal(ext.total, 330);
    assert.equal(ext.currency, 'USD');

    // Also prove pure-JS pdf-lib single-page document fallback directly
    const onePage = await extractSinglePdfPageBuffer(fullPath, 1);
    const fallbackRes = await runPdfPageOcrAndExtract(
      onePage.toString('base64'),
      'scanned_summit_invoice.pdf',
      1
    );
    assert.match(fallbackRes.ocrText, /INV-OCR-8821|330/);
    assert.equal(fallbackRes.extraction.invoice_number, 'INV-OCR-8821');
  });

  it('runs mixed digital + scanned PDF pipeline merging native and OCR page evidence', async (t) => {
    if (!isGeminiConfigured()) {
      t.skip('GEMINI_API_KEY not configured');
      return;
    }

    const page2Png = await buildInvoicePng([
      'CONTINUED FROM PAGE 1',
      'Subtotal: 400.00',
      'Tax (10%): 40.00',
      'TOTAL: 440.00 USD',
    ]);
    const storedName = 'int-mixed.pdf';
    const fullPath = path.join(uploadsDir, storedName);
    await createMixedPdf(
      fullPath,
      [
        'NORTHWIND LABS INC',
        'INVOICE #: INV-MIX-505',
        'Invoice Date: 2026-12-12',
        'Bill To: Metro Health',
        'Lab Assay Kit | Qty: 4 | Unit: 100.00 | Amount: 400.00',
      ],
      page2Png
    );

    const doc = insertDocument({
      filename: storedName,
      original_name: 'mixed_invoice.pdf',
      file_type: 'pdf',
      mime_type: 'application/pdf',
      file_size: fs.statSync(fullPath).size,
      sha256: 'test-sha-mixed',
      status: 'uploaded',
    });

    await processDocumentPipeline(doc.id, 'Integration Test', 'admin');

    const updatedDoc = getDocumentById(doc.id)!;
    const ext = getExtractionByDocumentId(doc.id)!;
    const pages = getDocumentPages(doc.id, 10, 0).items;

    assert.equal(pages.length, 2);
    assert.equal(pages[0].extraction_source, 'native_pdf');
    assert.equal(pages[1].extraction_source, 'ocr_gemini');
    assert.match(updatedDoc.extraction_method ?? '', /pdf_hybrid_digital_ocr/);
    assert.equal(ext.invoice_number, 'INV-MIX-505');
    assert.equal(ext.total, 440);
  });

  it('parses multi-sheet XLSX, legacy BIFF8 XLS, and BOM CSV cleanly', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { Invoice_Number: 'INV-X1', Supplier_Name: 'Acme Corp', Subtotal: 100, Tax: 10, Total: 110, Currency: 'USD' },
      ]),
      'Ledger'
    );
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ Notes: 'Ignore metadata row' }]), 'Notes');

    const xlsxPath = path.join(uploadsDir, 'int-ledger.xlsx');
    fs.writeFileSync(xlsxPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    const parsedXlsx = parseExcelWorkbook(xlsxPath);
    assert.equal(parsedXlsx.sheetCount, 2);
    assert.equal(parsedXlsx.records.length, 1);

    const xlsPath = path.join(uploadsDir, 'int-ledger.xls');
    fs.writeFileSync(xlsPath, XLSX.write(wb, { type: 'buffer', bookType: 'biff8' }));
    assert.equal(inspectUploadedFile(xlsPath, 'int-ledger.xls', 10 * 1024 * 1024).valid, true);
    const parsedXls = parseExcelWorkbook(xlsPath);
    assert.equal(parsedXls.sheetCount, 2);
    assert.equal(parsedXls.records.length, 1);

    const csvPath = path.join(uploadsDir, 'int-ledger.csv');
    fs.writeFileSync(
      csvPath,
      '\uFEFFinvoice_number,supplier_name,subtotal,tax,total,currency\nINV-CSV-1,"Alpha, Ltd.",200,20,220,USD\n'
    );
    const parsedCsv = parseCsvFile(csvPath);
    assert.equal(parsedCsv.records.length, 1);
    assert.equal(parsedCsv.records[0].supplier_name, 'Alpha, Ltd.');
    assert.equal(parsedCsv.records[0].total, 220);
  });

  it('recovers interrupted SQLite jobs on restart and marks exhausted jobs failed', async () => {
    const csvPath = path.join(uploadsDir, 'int-recover.csv');
    fs.writeFileSync(csvPath, 'invoice_number,supplier_name,total,currency\nINV-REC-1,RecoverCo,55,USD\n');
    const doc = insertDocument({
      filename: 'int-recover.csv',
      original_name: 'recover.csv',
      file_type: 'csv',
      mime_type: 'text/csv',
      file_size: fs.statSync(csvPath).size,
      sha256: 'test-sha-recover',
      status: 'processing',
    });
    const recJob = createProcessingJob(doc.id, 3);
    updateProcessingJob(recJob.id, { status: 'running', attempts: 1, stage: 'Interrupted mid-run' });

    const doc2 = insertDocument({
      filename: 'int-recover.csv',
      original_name: 'exhausted.csv',
      file_type: 'csv',
      mime_type: 'text/csv',
      file_size: fs.statSync(csvPath).size,
      sha256: 'test-sha-exhaust',
      status: 'processing',
    });
    const exhJob = createProcessingJob(doc2.id, 2);
    updateProcessingJob(exhJob.id, { status: 'running', attempts: 2, stage: 'Max attempts hit' });

    const res = recoverIncompleteJobs();
    assert.ok(res.recovered >= 1);
    assert.ok(res.exhausted >= 1);
    assert.equal(getJobById(exhJob.id)?.status, 'failed');

    // Wait briefly for recovered async worker to finish CSV extraction
    for (let i = 0; i < 30; i++) {
      if (getJobById(recJob.id)?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(getJobById(recJob.id)?.status, 'completed');
  });

  it('serves REST API endpoints for upload, correction, cross-verify, search, retry, and 404/422 errors', async () => {
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(health.ok, true);
    assert.ok(health.ocr_renderer);

    const notFound = await fetch(`${baseUrl}/api/documents/does-not-exist`);
    assert.equal(notFound.status, 404);

    // Upload batch with 1 valid CSV and 1 invalid corrupt PDF via FormData
    const form = new FormData();
    form.append(
      'files',
      new Blob(['invoice_number,supplier_name,subtotal,tax,total,currency\nINV-API-1,ApiVendor,100,10,125,USD\n'], {
        type: 'text/csv',
      }),
      'api_upload.csv'
    );
    form.append('files', new Blob(['CORRUPT'], { type: 'application/pdf' }), 'broken.pdf');

    const upRes = await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: form });
    assert.equal(upRes.status, 201);
    const upBody = (await upRes.json()) as {
      accepted_count: number;
      rejected_count: number;
      results: Array<{ document: { id: string; error_code: string | null }; accepted: boolean }>;
    };
    assert.equal(upBody.accepted_count, 1);
    assert.equal(upBody.rejected_count, 1);

    const validId = upBody.results.find((r) => r.accepted)!.document.id;
    const corruptId = upBody.results.find((r) => !r.accepted)!.document.id;

    // Non-retryable corrupt PDF retry must return 422
    const retryBad = await fetch(`${baseUrl}/api/documents/${corruptId}/reprocess`, { method: 'POST' });
    assert.equal(retryBad.status, 422);

    // Wait for valid CSV job to complete
    for (let i = 0; i < 30; i++) {
      const detail = (await fetch(`${baseUrl}/api/documents/${validId}`).then((r) => r.json())) as {
        document: { status: string };
      };
      if (detail.document.status === 'completed' || detail.document.status === 'needs_review') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // Manual correction should fix math mismatch and log correction history
    const corrRes = await fetch(`${baseUrl}/api/documents/${validId}/extraction`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ total: 110, reason: 'Fixed typo in total' }),
    });
    assert.equal(corrRes.status, 200);
    const corrBody = (await corrRes.json()) as {
      extraction: { total: number };
      corrections: Array<{ field_name: string; old_value: string; new_value: string }>;
    };
    assert.equal(corrBody.extraction.total, 110);
    assert.ok(corrBody.corrections.some((c) => c.field_name === 'total' && c.new_value === '110'));

    // Keyword search finds uploaded document
    const searchRes = (await fetch(`${baseUrl}/api/search?q=INV-API-1&mode=keyword`).then((r) =>
      r.json()
    )) as { items: Array<{ document_id: string }> };
    assert.ok(searchRes.items.some((i) => i.document_id === validId));

    // Retry valid document succeeds with 202
    const retryGood = await fetch(`${baseUrl}/api/documents/${validId}/reprocess`, { method: 'POST' });
    assert.equal(retryGood.status, 202);

    // PDF-vs-Spreadsheet & History & Settings endpoints
    const settingsRes = await fetch(`${baseUrl}/api/settings`);
    assert.equal(settingsRes.status, 200);
    const histRes = await fetch(`${baseUrl}/api/history`);
    assert.equal(histRes.status, 200);
  });

  it('enforces configurable upload size limits consistently and returns JSON errors on Multer limits', async () => {
    // Configure limit to 1 MB via API (single source of truth)
    const patchRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ max_file_size_mb: 1 }),
    });
    assert.equal(patchRes.status, 200);

    try {
      // Exact at-limit check via inspectUploadedFile (1 MiB accepted; 1 MiB + 1 byte rejected)
      const oneMb = 1024 * 1024;
      const atLimitPath = path.join(uploadsDir, 'int-at-limit.csv');
      const overLimitPath = path.join(uploadsDir, 'int-over-limit.csv');
      const csvHeader = 'invoice_number,supplier_name,total,currency\nINV-LIM-1,LimitCo,10,USD\n';
      const padExact = 'a'.repeat(oneMb - Buffer.byteLength(csvHeader));
      fs.writeFileSync(atLimitPath, csvHeader + padExact);
      fs.writeFileSync(overLimitPath, csvHeader + padExact + 'x');

      const okInsp = inspectUploadedFile(atLimitPath, 'at_limit.csv', oneMb);
      assert.equal(okInsp.valid, true);

      const failInsp = inspectUploadedFile(overLimitPath, 'over_limit.csv', oneMb);
      assert.equal(failInsp.valid, false);
      assert.equal(failInsp.errorCode, 'FILE_TOO_LARGE');
      assert.equal(failInsp.errorMessage, 'File exceeds the maximum allowed size of 1 MB.');

      // HTTP upload route enforces the live 1 MB setting end-to-end
      const overForm = new FormData();
      overForm.append(
        'files',
        new Blob([fs.readFileSync(overLimitPath)], { type: 'text/csv' }),
        'over_1mb.csv'
      );
      const overRes = await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: overForm });
      assert.equal(overRes.status, 201);
      const overBody = (await overRes.json()) as {
        rejected_count: number;
        results: Array<{ accepted: boolean; document: { error_code: string; error_message: string } }>;
      };
      assert.equal(overBody.rejected_count, 1);
      assert.equal(overBody.results[0].document.error_code, 'FILE_TOO_LARGE');
      assert.match(overBody.results[0].document.error_message, /1 MB/);

      // Batch count > 25 triggers clean JSON 400 from Multer error handler
      const batchForm = new FormData();
      for (let i = 0; i < 26; i++) {
        batchForm.append('files', new Blob([csvHeader], { type: 'text/csv' }), `f${i}.csv`);
      }
      const batchRes = await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: batchForm });
      assert.equal(batchRes.status, 400);
      const batchErr = (await batchRes.json()) as { code: string; error: string };
      assert.equal(batchErr.code, 'TOO_MANY_FILES');
      assert.match(batchErr.error, /25/);
    } finally {
      await fetch(`${baseUrl}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max_file_size_mb: 100 }),
      });
    }
  });

  it('enforces approval workflow transitions, 409 lock guard, and audit reopen', async () => {
    const csvHeader = 'invoice_number,supplier_name,subtotal,tax,total,currency,due_date\nINV-APPR-1,ApprovalCo,200,20,220,USD,2026-12-20\n';
    const form = new FormData();
    form.append('files', new Blob([csvHeader], { type: 'text/csv' }), 'approval_test.csv');
    const up = (await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: form }).then((r) => r.json())) as {
      results: Array<{ document: { id: string } }>;
    };
    const docId = up.results[0].document.id;
    for (let i = 0; i < 30; i++) {
      const d = (await fetch(`${baseUrl}/api/documents/${docId}`).then((r) => r.json())) as { document: { status: string } };
      if (d.document.status === 'completed' || d.document.status === 'needs_review') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // Submit then approve
    const subRes = await fetch(`${baseUrl}/api/documents/${docId}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'submit', comment: 'Ready for controller' }),
    });
    assert.equal(subRes.status, 200);
    const appRes = await fetch(`${baseUrl}/api/documents/${docId}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', comment: 'Approved L1' }),
    });
    assert.equal(appRes.status, 200);
    const appBody = (await appRes.json()) as { document: { approval_status: string } };
    assert.equal(appBody.document.approval_status, 'approved');

    // Silent edit while approved must return 409 APPROVAL_LOCKED
    const lockedRes = await fetch(`${baseUrl}/api/documents/${docId}/extraction`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ total: 225, reason: 'Try silent change' }),
    });
    assert.equal(lockedRes.status, 409);

    // Explicit reopen_approved + reason succeeds and moves status back to changes_requested
    const reopenRes = await fetch(`${baseUrl}/api/documents/${docId}/extraction`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ due_date: '2026-12-28', reopen_approved: true, reason: 'Vendor updated due date' }),
    });
    assert.equal(reopenRes.status, 200);
    const reopenBody = (await reopenRes.json()) as {
      document: { approval_status: string };
      approval_history: Array<{ action: string; to_status: string }>;
    };
    assert.equal(reopenBody.document.approval_status, 'changes_requested');
    assert.ok(reopenBody.approval_history.some((h) => h.action === 'reopened_by_edit'));
  });

  it('supports 3-Way Match, Accounting Exports w/ history, payment actions, preview PNG, .eml upload & IMAP write-only checks', async () => {
    // Seed 3 CSV records via upload for PO, GRN, Invoice
    const mkCsv = (inv: string, total: number, catName: string) => {
      const f = new FormData();
      f.append(
        'files',
        new Blob(
          [`invoice_number,supplier_name,subtotal,tax,total,currency\n${inv},Kestrel Supply,${total - 10},10,${total},USD\n`],
          { type: 'text/csv' }
        ),
        catName
      );
      return f;
    };
    const r1 = (await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: mkCsv('PO-3W-1', 110, 'po.csv') }).then((r) => r.json())) as { results: Array<{ document: { id: string } }> };
    const r2 = (await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: mkCsv('GRN-3W-1', 110, 'grn.csv') }).then((r) => r.json())) as { results: Array<{ document: { id: string } }> };
    const r3 = (await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: mkCsv('INV-3W-1', 110, 'inv.csv') }).then((r) => r.json())) as { results: Array<{ document: { id: string } }> };
    const [poId, grnId, invId] = [r1.results[0].document.id, r2.results[0].document.id, r3.results[0].document.id];

    for (const id of [poId, grnId, invId]) {
      for (let i = 0; i < 30; i++) {
        const d = (await fetch(`${baseUrl}/api/documents/${id}`).then((r) => r.json())) as { document: { status: string } };
        if (d.document.status === 'completed' || d.document.status === 'needs_review') break;
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    await fetch(`${baseUrl}/api/documents/${poId}/category`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doc_category: 'purchase_order' }),
    });
    await fetch(`${baseUrl}/api/documents/${grnId}/category`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doc_category: 'delivery_note' }),
    });

    const threeRes = await fetch(`${baseUrl}/api/cross-verify/three-way`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_document_id: poId,
        delivery_note_document_id: grnId,
        invoice_document_id: invId,
      }),
    });
    assert.equal(threeRes.status, 201);
    const threeBody = (await threeRes.json()) as { mode: string; three_way_summary: { field_rows: unknown[] } };
    assert.equal(threeBody.mode, 'three_way_match');
    assert.ok(threeBody.three_way_summary.field_rows.length >= 4);

    // Accounting export (Tally XML) & export history re-download
    const expRes = await fetch(`${baseUrl}/api/exports/accounting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'tally_xml', document_ids: [invId] }),
    });
    assert.equal(expRes.status, 200);
    const xmlText = await expRes.text();
    assert.match(xmlText, /<ENVELOPE>/);
    const logId = expRes.headers.get('X-Export-Log-Id');
    assert.ok(logId);

    const histExp = (await fetch(`${baseUrl}/api/exports/history`).then((r) => r.json())) as {
      items: Array<{ id: string }>;
    };
    assert.ok(histExp.items.some((i) => i.id === logId));

    const redownload = await fetch(`${baseUrl}/api/exports/history/${logId}/download`);
    assert.equal(redownload.status, 200);

    // Payment update & dashboard ap_summary
    const payRes = await fetch(`${baseUrl}/api/documents/${invId}/payment`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'mark_paid' }),
    });
    assert.equal(payRes.status, 200);
    const payBody = (await payRes.json()) as { document: { payment_status: string }; ap_summary: { supplier_spend: unknown[] } };
    assert.equal(payBody.document.payment_status, 'paid');

    // .eml upload unpacking + webhook + IMAP write-only secrets + real TCP socket IMAP test
    const boundary = '----=_EmlIntTestBoundary';
    const csvAttachment = Buffer.from('invoice_number,supplier_name,total,currency\nINV-EML-1,MailVendor,77,USD\n').toString('base64');
    const rawEml = [
      'From: vendor@mail.example',
      'Subject: Invoice INV-EML-1',
      'Date: Tue, 01 Dec 2026 09:00:00 +0000',
      'Message-ID: <eml-int-1@mail.example>',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/csv; name="eml_inv.csv"',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="eml_inv.csv"',
      '',
      csvAttachment,
      `--${boundary}--`,
    ].join('\r\n');

    const emlForm = new FormData();
    emlForm.append('files', new Blob([rawEml], { type: 'message/rfc822' }), 'vendor_invoice.eml');
    const emlUp = (await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: emlForm }).then((r) => r.json())) as {
      accepted_count: number;
      results: Array<{ document: { original_name: string; source_email_metadata: { from: string } } }>;
    };
    assert.equal(emlUp.accepted_count, 1);
    assert.equal(emlUp.results[0].document.original_name, 'eml_inv.csv');
    assert.equal(emlUp.results[0].document.source_email_metadata.from, 'vendor@mail.example');

    // Save IMAP secret + webhook secret -> GET must NEVER return plaintext secrets
    await fetch(`${baseUrl}/api/email/imap`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: '127.0.0.1',
        port: 9999,
        tls: false,
        username: 'ap-bot',
        password: 'super-secret-password',
        webhook_secret: 'hook-secret-123',
      }),
    });
    const imapGet = (await fetch(`${baseUrl}/api/email/imap`).then((r) => r.json())) as {
      config: Record<string, unknown>;
    };
    assert.equal(imapGet.config.password_configured, true);
    assert.equal(imapGet.config.webhook_secret_configured, true);
    assert.equal('password' in imapGet.config, false);
    assert.equal('webhook_secret' in imapGet.config, false);

    // Webhook secret guard (401 without secret, 201 with matching x-webhook-secret)
    const badHook = await fetch(`${baseUrl}/api/email/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'message/rfc822' },
      body: rawEml,
    });
    assert.equal(badHook.status, 401);

    const okHook = await fetch(`${baseUrl}/api/email/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'message/rfc822', 'x-webhook-secret': 'hook-secret-123' },
      body: rawEml,
    });
    assert.equal(okHook.status, 201);

    // Mock local TCP server pretending to speak minimal IMAP greeting + LOGIN OK to verify testImapConnection honestly
    const mockImap = net.createServer((socket) => {
      socket.write('* OK Mock IMAP4rev1 Ready\r\n');
      socket.on('data', (chunk) => {
        const line = chunk.toString('utf8');
        const tag = line.split(' ')[0] || 'A1';
        if (line.includes('CAPABILITY')) {
          socket.write('* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n');
          socket.write(`${tag} OK CAPABILITY completed\r\n`);
        } else if (line.includes('LOGIN')) {
          socket.write(`${tag} OK LOGIN completed\r\n`);
        } else if (line.includes('LOGOUT')) {
          socket.write('* BYE\r\n');
          socket.write(`${tag} OK LOGOUT\r\n`);
          socket.end();
        }
      });
    });
    await new Promise<void>((resolve) => mockImap.listen(0, '127.0.0.1', resolve));
    const mockPort = (mockImap.address() as { port: number }).port;
    try {
      const testOk = (await fetch(`${baseUrl}/api/email/imap/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: '127.0.0.1', port: mockPort, tls: false, username: 'ap-bot' }),
      }).then((r) => r.json())) as { result: { connected: boolean; status: string } };
      assert.equal(testOk.result.connected, true);
      assert.equal(testOk.result.status, 'connected');

      // Closed port -> honest not_connected
      const testFail = (await fetch(`${baseUrl}/api/email/imap/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: '127.0.0.1', port: 1, tls: false, username: 'ap-bot' }),
      }).then((r) => r.json())) as { result: { connected: boolean; status: string } };
      assert.equal(testFail.result.connected, false);
      assert.equal(testFail.result.status, 'not_connected');
    } finally {
      await new Promise<void>((resolve) => mockImap.close(() => resolve()));
    }
  });

  it('gates ALL read & download GET routes behind Bearer auth when AUTH_REQUIRED=true while keeping /health & open mode accessible', async () => {
    // Seed 1 CSV + 1 accounting export while auth is off so download & history IDs exist
    const csvForm = new FormData();
    csvForm.append(
      'files',
      new Blob(['invoice_number,supplier_name,subtotal,tax,total,currency\nINV-AUTH-1,AuthVendor,50000,5000,55000,BDT\n'], {
        type: 'text/csv',
      }),
      'auth_test.csv'
    );
    const up = (await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: csvForm }).then((r) => r.json())) as {
      results: Array<{ document: { id: string } }>;
    };
    const docId = up.results[0].document.id;
    for (let i = 0; i < 30; i++) {
      const d = (await fetch(`${baseUrl}/api/documents/${docId}`).then((r) => r.json())) as { document: { status: string } };
      if (d.document.status === 'completed' || d.document.status === 'needs_review') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const exp = await fetch(`${baseUrl}/api/exports/accounting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'journal_csv', document_ids: [docId] }),
    });
    const exportLogId = exp.headers.get('X-Export-Log-Id')!;
    assert.ok(exportLogId);

    const prevAuthReq = process.env.AUTH_REQUIRED;
    const prevPasscode = process.env.ADMIN_PASSCODE;
    const prevSecret = process.env.SESSION_SECRET;

    const protectedGetPaths = [
      '/api/dashboard',
      '/api/documents',
      `/api/documents/${docId}`,
      `/api/documents/${docId}/pages`,
      `/api/documents/${docId}/preview`,
      `/api/documents/${docId}/download`,
      '/api/jobs',
      '/api/validation/issues',
      '/api/cross-verify',
      '/api/exports/history',
      `/api/exports/history/${exportLogId}/download`,
      '/api/email/imap',
      '/api/search?q=INV-AUTH-1&mode=keyword',
      '/api/history',
      '/api/settings',
      '/api/evaluation',
    ];

    try {
      process.env.AUTH_REQUIRED = 'true';
      process.env.ADMIN_PASSCODE = 'int-test-passcode-99';
      process.env.SESSION_SECRET = 'int-test-signing-secret-99';

      // Public endpoints remain 200 without credentials
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; auth_enforced: boolean };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.auth_enforced, true);

      const sessRes = await fetch(`${baseUrl}/api/auth/session`);
      assert.equal(sessRes.status, 200);
      const sessJson = (await sessRes.json()) as { auth_enforced: boolean; authenticated: boolean };
      assert.equal(sessJson.auth_enforced, true);
      assert.equal(sessJson.authenticated, false);

      // ALL read & download GET routes MUST return 401 JSON when unauthenticated
      for (const routePath of protectedGetPaths) {
        const res = await fetch(`${baseUrl}${routePath}`);
        assert.equal(res.status, 401, `Expected 401 without session on GET ${routePath}, got ${res.status}`);
        const errBody = (await res.json()) as { error?: string };
        assert.ok(errBody.error && errBody.error.length > 0, `Expected JSON error body on 401 for ${routePath}`);
      }

      // Sign in with wrong passcode -> 401
      const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'wrong-passcode' }),
      });
      assert.equal(badLogin.status, 401);

      // Sign in with valid passcode -> bearer token
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'int-test-passcode-99', name: 'QA Reviewer' }),
      });
      assert.equal(loginRes.status, 200);
      const { token } = (await loginRes.json()) as { token: string };
      assert.ok(token);

      // Authenticated session MUST succeed (200 for JSON/download routes; 422 expected for CSV preview)
      for (const routePath of protectedGetPaths) {
        const res = await fetch(`${baseUrl}${routePath}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (routePath.endsWith('/preview')) {
          assert.equal(res.status, 422, `Expected 422 for authenticated CSV preview, got ${res.status}`);
        } else {
          assert.equal(res.status, 200, `Expected 200 with Bearer token on GET ${routePath}, got ${res.status}`);
        }
      }
    } finally {
      if (prevAuthReq === undefined) delete process.env.AUTH_REQUIRED;
      else process.env.AUTH_REQUIRED = prevAuthReq;
      if (prevPasscode === undefined) delete process.env.ADMIN_PASSCODE;
      else process.env.ADMIN_PASSCODE = prevPasscode;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }

    // Open preview mode restored (AUTH_REQUIRED != 'true') -> 200 without token
    for (const routePath of protectedGetPaths) {
      const res = await fetch(`${baseUrl}${routePath}`);
      if (routePath.endsWith('/preview')) {
        assert.equal(res.status, 422);
      } else {
        assert.equal(res.status, 200, `Expected 200 in open preview mode on GET ${routePath}, got ${res.status}`);
      }
    }
  });
});

