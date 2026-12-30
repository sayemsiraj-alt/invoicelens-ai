import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseCsv } from 'csv-parse/sync';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import type { BoundingBox, ExtractedInvoice, SpreadsheetRecord } from '../src/lib/types';

const execFileAsync = promisify(execFile);

export class PdfParseError extends Error {
  code: 'ENCRYPTED_PDF' | 'EMPTY_PDF' | 'CORRUPTED_PDF';
  constructor(code: 'ENCRYPTED_PDF' | 'EMPTY_PDF' | 'CORRUPTED_PDF', message: string) {
    super(message);
    this.name = 'PdfParseError';
    this.code = code;
  }
}

let cachedGsVersion: string | null | undefined;

export function getGhostscriptVersion(): string | null {
  if (cachedGsVersion !== undefined) return cachedGsVersion;
  try {
    const out = execFileSync('gs', ['--version'], {
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    cachedGsVersion = out || null;
  } catch {
    cachedGsVersion = null;
  }
  return cachedGsVersion;
}

export function isGhostscriptAvailable(): boolean {
  return getGhostscriptVersion() !== null;
}

/**
 * Rasterizes a single PDF page to a PNG buffer using Ghostscript with strict
 * argument arrays (-dSAFER, no shell interpolation) inside an isolated temp dir.
 */
export async function renderPdfPageToPng(
  filePath: string,
  pageNumber: number,
  dpi = 200
): Promise<Buffer> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new Error(`Invalid PDF page number: ${pageNumber}`);
  }
  const safeDpi = Math.max(72, Math.min(300, Math.round(dpi)));
  const resolvedInput = path.resolve(filePath);
  if (!fs.existsSync(resolvedInput)) {
    throw new Error('Source PDF file not found for page rasterization.');
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'invoicelens-gs-'));
  const outPath = path.join(tmpDir, `page-${pageNumber}.png`);

  try {
    await execFileAsync(
      'gs',
      [
        '-q',
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-dUseCropBox',
        '-sDEVICE=png16m',
        '-dTextAlphaBits=4',
        '-dGraphicsAlphaBits=4',
        `-r${safeDpi}`,
        `-dFirstPage=${pageNumber}`,
        `-dLastPage=${pageNumber}`,
        `-sOutputFile=${outPath}`,
        resolvedInput,
      ],
      { timeout: 25_000, maxBuffer: 4 * 1024 * 1024 }
    );

    if (!fs.existsSync(outPath)) {
      throw new Error(`Ghostscript did not produce output image for page ${pageNumber}.`);
    }
    const buf = fs.readFileSync(outPath);
    if (buf.length === 0) {
      throw new Error(`Ghostscript produced an empty image for page ${pageNumber}.`);
    }
    return buf;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

/**
 * Pure-JS fallback: splits a single page from a PDF into its own 1-page PDF buffer
 * using pdf-lib so it can be sent directly to Gemini Vision/document OCR if Ghostscript
 * is unavailable or fails on a specific page.
 */
export async function extractSinglePdfPageBuffer(
  filePath: string,
  pageNumber: number
): Promise<Buffer> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new Error(`Invalid PDF page number: ${pageNumber}`);
  }
  const bytes = fs.readFileSync(path.resolve(filePath));
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: false });
  const total = srcDoc.getPageCount();
  if (pageNumber > total) {
    throw new Error(`Requested page ${pageNumber} exceeds document page count (${total}).`);
  }
  const singleDoc = await PDFDocument.create();
  const [copied] = await singleDoc.copyPages(srcDoc, [pageNumber - 1]);
  singleDoc.addPage(copied);
  const out = await singleDoc.save();
  return Buffer.from(out);
}

export interface ParsedPage {
  page_number: number;
  sheet_name: string | null;
  extraction_source: 'native_pdf' | 'ocr_gemini' | 'spreadsheet' | 'csv' | 'none';
  raw_text: string;
  is_scanned: boolean;
  confidence?: number | null;
  ocr_engine?: string | null;
  processing_time_ms: number;
}

export interface PdfLineBox {
  page: number;
  text: string;
  bbox: BoundingBox;
}

export interface PdfParseResult {
  pageCount: number;
  pages: ParsedPage[];
  scannedPageCount: number;
  totalChars: number;
  lineBoxes: PdfLineBox[];
}

export interface PreprocessedImageResult {
  pngBuffer: Buffer;
  mimeType: string;
  width: number;
  height: number;
  qualityScore: number;
  qualityNotes: string;
  preprocessingApplied: string[];
}

export interface SpreadsheetParseResult {
  sheetCount: number;
  pages: ParsedPage[];
  records: SpreadsheetRecord[];
  totalChars: number;
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function classifyPdfLoadError(err: unknown): PdfParseError {
  if (err instanceof PdfParseError) return err;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (
    name === 'PasswordException' ||
    /password|encrypted|no password given|incorrect password/i.test(msg)
  ) {
    return new PdfParseError(
      'ENCRYPTED_PDF',
      'This PDF is password-protected or encrypted and cannot be extracted without unlocking it first.'
    );
  }
  return new PdfParseError(
    'CORRUPTED_PDF',
    `PDF structure could not be parsed (${msg.slice(0, 180)}). The file may be corrupted or truncated.`
  );
}

/**
 * Memory-bounded, page-by-page PDF text extractor built on pdfjs-dist legacy ESM build.
 * Detects encrypted/empty/corrupted PDFs cleanly and safely handles 1000+ page PDFs.
 */
export async function parsePdfChunked(
  filePath: string,
  options: {
    batchSize?: number;
    onProgress?: (currentPage: number, totalPages: number) => void;
    scannedCharThreshold?: number;
  } = {}
): Promise<PdfParseResult> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(filePath));
  if (data.byteLength === 0) {
    throw new PdfParseError('EMPTY_PDF', 'The PDF file is empty (0 bytes).');
  }

  let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
  let pdfDoc: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;

  try {
    loadingTask = pdfjsLib.getDocument({
      data,
      verbosity: 0,
      useSystemFonts: true,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {});
    }
    throw classifyPdfLoadError(err);
  }

  const pageCount = pdfDoc.numPages;
  if (pageCount === 0) {
    await loadingTask.destroy().catch(() => {});
    throw new PdfParseError('EMPTY_PDF', 'The PDF file contains 0 pages.');
  }

  const pages: ParsedPage[] = [];
  const lineBoxes: PdfLineBox[] = [];
  const scannedThreshold = options.scannedCharThreshold ?? 25;
  const batchSize = Math.max(options.batchSize ?? 10, 1);
  let scannedPageCount = 0;
  let totalChars = 0;

  try {
    for (let start = 1; start <= pageCount; start += batchSize) {
      const end = Math.min(start + batchSize - 1, pageCount);
      for (let pageNum = start; pageNum <= end; pageNum++) {
        const pStart = Date.now();
        const page = await pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale: 1 });
        const pageW = Math.max(viewport.width || 612, 1);
        const pageH = Math.max(viewport.height || 792, 1);
        const textContent = await page.getTextContent();

        // Reconstruct readable lines by grouping text items with similar vertical Y coordinate
        const lineBuckets = new Map<
          number,
          Array<{ x: number; y: number; w: number; h: number; str: string }>
        >();
        for (const item of textContent.items) {
          if (!('str' in item) || !item.str.trim()) continue;
          const transform = item.transform as number[] | undefined;
          const x = transform ? transform[4] : 0;
          const rawY = transform ? transform[5] : 0;
          const fontH = transform ? Math.max(Math.abs(transform[3]), Math.abs(transform[0]), 9) : 11;
          const itemW =
            'width' in item && typeof item.width === 'number' && item.width > 0
              ? item.width
              : Math.max(item.str.length * 5, 10);
          const yKey = Math.round(rawY / 3) * 3;
          const bucket = lineBuckets.get(yKey) ?? [];
          bucket.push({ x, y: rawY, w: itemW, h: fontH, str: item.str });
          lineBuckets.set(yKey, bucket);
        }

        const sortedYs = Array.from(lineBuckets.keys()).sort((a, b) => b - a);
        const lines = sortedYs.map((yKey) => {
          const items = lineBuckets.get(yKey)!.sort((a, b) => a.x - b.x);
          const lineStr = normalizeText(items.map((i) => i.str).join(' '));

          // Retain real normalized geometry for up to 30 candidate pages to keep memory bounded
          if (pageNum <= 30 && lineStr) {
            const minX = Math.min(...items.map((i) => i.x));
            const maxX = Math.max(...items.map((i) => i.x + i.w));
            const baselineY = Math.min(...items.map((i) => i.y));
            const maxH = Math.max(...items.map((i) => i.h), 10);
            const topY = Math.max(0, pageH - (baselineY + maxH * 1.05));
            const normX = Math.max(0, Math.min(0.98, (minX - 4) / pageW));
            const normY = Math.max(0, Math.min(0.98, topY / pageH));
            const normW = Math.max(0.02, Math.min(1 - normX, (maxX - minX + 10) / pageW));
            const normH = Math.max(0.014, Math.min(1 - normY, (maxH * 1.35) / pageH));
            lineBoxes.push({
              page: pageNum,
              text: lineStr,
              bbox: {
                x: Math.round(normX * 10000) / 10000,
                y: Math.round(normY * 10000) / 10000,
                width: Math.round(normW * 10000) / 10000,
                height: Math.round(normH * 10000) / 10000,
              },
            });
          }

          return lineStr;
        });

        const rawText = normalizeText(lines.join('\n'));
        const isScanned = rawText.length < scannedThreshold;
        if (isScanned) scannedPageCount++;
        totalChars += rawText.length;

        pages.push({
          page_number: pageNum,
          sheet_name: null,
          extraction_source: isScanned ? 'none' : 'native_pdf',
          raw_text: rawText,
          is_scanned: isScanned,
          confidence: isScanned ? null : 1.0,
          ocr_engine: isScanned ? null : 'pdfjs-native-text',
          processing_time_ms: Date.now() - pStart,
        });

        // Release per-page pdfjs structures immediately for 1000-page memory safety
        page.cleanup();
      }
      if (options.onProgress) {
        options.onProgress(end, pageCount);
      }
      // Yield to the event loop between batches so API requests remain responsive
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    await loadingTask.destroy();
  }

  return { pageCount, pages, scannedPageCount, totalChars, lineBoxes };
}

/**
 * Matches field_evidence entries against measured pdfjs line geometry.
 * Attaches bbox ONLY when an actual text line match exists on that page; otherwise leaves bbox null.
 */
export function attachRealPdfEvidenceBboxes(
  extraction: ExtractedInvoice,
  lineBoxes: PdfLineBox[]
): ExtractedInvoice {
  if (!lineBoxes || lineBoxes.length === 0) return extraction;

  const findRealBox = (
    pageHint: number | null | undefined,
    snippet: string | null | undefined,
    rawVal: string | null
  ): BoundingBox | null => {
    const candidates = pageHint ? lineBoxes.filter((l) => l.page === pageHint) : lineBoxes;
    const pool = candidates.length > 0 ? candidates : lineBoxes;

    const needles = [snippet, rawVal]
      .filter((s): s is string => Boolean(s && s.trim().length >= 2))
      .map((s) => s.trim().toLowerCase());

    for (const needle of needles) {
      const exact = pool.find((l) => l.text.toLowerCase().includes(needle));
      if (exact) return exact.bbox;
    }
    return null;
  };

  const valueByField: Record<string, string | null> = {
    invoice_number: extraction.invoice_number,
    po_number: extraction.po_number ?? null,
    invoice_date: extraction.invoice_date,
    due_date: extraction.due_date ?? null,
    supplier_name: extraction.supplier_name,
    customer_name: extraction.customer_name,
    subtotal: extraction.subtotal !== null ? extraction.subtotal.toFixed(2) : null,
    tax: extraction.tax !== null ? extraction.tax.toFixed(2) : null,
    total: extraction.total !== null ? extraction.total.toFixed(2) : null,
    currency: extraction.currency,
  };

  return {
    ...extraction,
    field_evidence: extraction.field_evidence.map((ev) => ({
      ...ev,
      bbox: ev.bbox ?? findRealBox(ev.page, ev.snippet, valueByField[ev.field] ?? null),
    })),
  };
}

/**
 * Assesses image quality (resolution, contrast, brightness, edge variance) and
 * applies preprocessing (EXIF auto-rotate, upscale low-res scans, grayscale,
 * normalize, sharpen, resize) converting TIFF/JPG/PNG cleanly to PNG for Vision OCR.
 */
export async function preprocessImageForOcr(
  input: string | Buffer,
  enablePreprocess = true
): Promise<PreprocessedImageResult> {
  const image = sharp(input, { failOn: 'error' });
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;

  if (width === 0 || height === 0) {
    throw new Error('Image has invalid zero dimensions or is corrupted.');
  }

  // Compute raw luminance stats & edge sharpness proxy on a downscaled grayscale sample
  const sample = await sharp(input)
    .rotate()
    .grayscale()
    .resize({ width: Math.min(width, 512), height: Math.min(height, 512), fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const px = sample.data;
  const w = sample.info.width;
  const h = sample.info.height;
  let sum = 0;
  for (let i = 0; i < px.length; i++) sum += px[i];
  const mean = sum / Math.max(px.length, 1);

  let varSum = 0;
  for (let i = 0; i < px.length; i++) {
    const d = px[i] - mean;
    varSum += d * d;
  }
  const stdDev = Math.sqrt(varSum / Math.max(px.length, 1));

  // Simple Laplacian gradient energy proxy for sharpness/blur detection
  let gradSum = 0;
  let gradCount = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const lap = Math.abs(4 * px[idx] - px[idx - 1] - px[idx + 1] - px[idx - w] - px[idx + w]);
      gradSum += lap;
      gradCount++;
    }
  }
  const edgeScore = gradCount > 0 ? gradSum / gradCount : 0;

  const notes: string[] = [];
  let qualityScore = 1.0;

  if (Math.max(width, height) < 600) {
    qualityScore -= 0.35;
    notes.push(`Low resolution (${width}×${height}px).`);
  }
  if (stdDev < 22) {
    qualityScore -= 0.3;
    notes.push(`Low contrast (luminance σ=${stdDev.toFixed(1)}).`);
  }
  if (mean < 50 || mean > 245) {
    qualityScore -= 0.25;
    notes.push(`Suboptimal exposure (mean luminance=${mean.toFixed(0)}/255).`);
  }
  if (edgeScore < 6.5) {
    qualityScore -= 0.2;
    notes.push(`Potential blur or faint text (edge energy=${edgeScore.toFixed(1)}).`);
  }

  qualityScore = Math.max(0.05, Math.min(1.0, Math.round(qualityScore * 100) / 100));
  if (notes.length === 0) {
    notes.push(`Clear scan (${width}×${height}px, σ=${stdDev.toFixed(1)}, edge=${edgeScore.toFixed(1)}).`);
  }

  const applied: string[] = [];
  let pipeline = sharp(input, { failOn: 'error' }).rotate();
  applied.push('exif_autorotate');

  const maxDim = Math.max(width, height);
  if (maxDim > 2048) {
    pipeline = pipeline.resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true });
    applied.push('resize_2048');
  } else if (enablePreprocess && maxDim < 1200) {
    // Upscale small scans smoothly (capped at 2x) to improve character legibility for Vision OCR
    const scale = Math.min(2, 1600 / Math.max(maxDim, 1));
    const targetW = Math.round(width * scale);
    const targetH = Math.round(height * scale);
    pipeline = pipeline.resize({ width: targetW, height: targetH, kernel: sharp.kernel.lanczos3 });
    applied.push(`upscale_${targetW}x${targetH}`);
  }

  if (enablePreprocess) {
    if (qualityScore < 0.8) {
      pipeline = pipeline.grayscale().normalize().sharpen({ sigma: 1.2 });
      applied.push('grayscale', 'contrast_normalize', 'sharpen');
    } else if (meta.format === 'tiff') {
      pipeline = pipeline.normalize();
      applied.push('tiff_normalize');
    }
  }

  const pngBuffer = await pipeline.png({ compressionLevel: 6 }).toBuffer();
  applied.push('convert_png');

  return {
    pngBuffer,
    mimeType: 'image/png',
    width,
    height,
    qualityScore,
    qualityNotes: notes.join(' '),
    preprocessingApplied: applied,
  };
}

function parseNumericCell(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? Math.round(val * 100) / 100 : null;
  const cleaned = String(val).replace(/[$€£¥,\s]/g, '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
}

function pickColumn(row: Record<string, unknown>, candidates: string[]): unknown {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const exact = keys.find((k) => k.trim().toLowerCase() === cand);
    if (exact && row[exact] !== undefined && row[exact] !== '') return row[exact];
  }
  for (const cand of candidates) {
    const partial = keys.find((k) => k.trim().toLowerCase().includes(cand));
    if (partial && row[partial] !== undefined && row[partial] !== '') return row[partial];
  }
  return null;
}

function normalizeDateCell(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  const str = String(val).trim();
  if (!str) return null;
  const d = new Date(str);
  if (!Number.isNaN(d.getTime()) && d.getUTCFullYear() >= 1990 && d.getUTCFullYear() <= 2100) {
    return d.toISOString().slice(0, 10);
  }
  return str;
}

function rowsToSpreadsheetRecords(
  rows: Array<Record<string, unknown>>,
  sheetName: string
): SpreadsheetRecord[] {
  const records: SpreadsheetRecord[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const hasValues = Object.values(row).some((v) => v !== null && v !== undefined && String(v).trim() !== '');
    if (!hasValues) continue;

    const inv = pickColumn(row, ['invoice_number', 'invoice number', 'invoice no', 'inv no', 'invoice #', 'invoice_id', 'invoice']);
    const date = pickColumn(row, ['invoice_date', 'invoice date', 'date', 'issued_date', 'bill_date']);
    const supplier = pickColumn(row, ['supplier_name', 'supplier', 'vendor_name', 'vendor', 'merchant', 'seller']);
    const customer = pickColumn(row, ['customer_name', 'customer', 'client_name', 'client', 'buyer', 'bill_to']);
    const subtotal = pickColumn(row, ['subtotal', 'sub_total', 'sub total', 'net_amount', 'net']);
    const tax = pickColumn(row, ['tax', 'vat', 'tax_amount', 'gst']);
    const total = pickColumn(row, ['total', 'total_amount', 'grand_total', 'amount_due', 'gross_amount', 'amount']);
    const currency = pickColumn(row, ['currency', 'curr', 'ccy']);

    // Skip non-invoice metadata/notes sheets that lack any identifier, vendor, or amount
    if (inv === null && supplier === null && subtotal === null && total === null) {
      continue;
    }

    records.push({
      sheet_name: sheetName,
      row_index: i + 2, // 1-indexed header + 1
      invoice_number: inv !== null ? String(inv).trim() : null,
      invoice_date: normalizeDateCell(date),
      supplier_name: supplier !== null ? String(supplier).trim() : null,
      customer_name: customer !== null ? String(customer).trim() : null,
      subtotal: parseNumericCell(subtotal),
      tax: parseNumericCell(tax),
      total: parseNumericCell(total),
      currency: currency !== null ? String(currency).trim().toUpperCase() : null,
      raw_row: row,
    });
  }
  return records;
}

/**
 * Multi-sheet Excel (.xlsx / .xls) parser.
 */
export function parseExcelWorkbook(filePath: string): SpreadsheetParseResult {
  const startAll = Date.now();
  const workbook = XLSX.read(fs.readFileSync(filePath), { type: 'buffer', cellDates: true, raw: false });
  const sheetNames = workbook.SheetNames;
  if (!sheetNames || sheetNames.length === 0) {
    throw new Error('Excel workbook contains no readable worksheets.');
  }

  const pages: ParsedPage[] = [];
  const allRecords: SpreadsheetRecord[] = [];
  let totalChars = 0;

  for (let i = 0; i < sheetNames.length; i++) {
    const sStart = Date.now();
    const sheetName = sheetNames[i];
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    const records = rowsToSpreadsheetRecords(rows, sheetName);
    allRecords.push(...records);

    const csvText = normalizeText(XLSX.utils.sheet_to_csv(sheet));
    totalChars += csvText.length;

    pages.push({
      page_number: i + 1,
      sheet_name: sheetName,
      extraction_source: 'spreadsheet',
      raw_text: csvText,
      is_scanned: false,
      processing_time_ms: Date.now() - sStart,
    });
  }

  if (totalChars === 0 && allRecords.length === 0 && Date.now() - startAll >= 0) {
    throw new Error('Workbook worksheets contain no data rows.');
  }

  return { sheetCount: sheetNames.length, pages, records: allRecords, totalChars };
}

/**
 * RFC-4180 CSV parser with UTF-8 BOM stripping and delimiter detection.
 */
export function parseCsvFile(filePath: string): SpreadsheetParseResult {
  const start = Date.now();
  let content = fs.readFileSync(filePath, 'utf8');
  if (content.charCodeAt(0) === 0xfeff) {
    content = content.slice(1);
  }
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('CSV file contains no readable rows.');
  }

  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delimiter = tabCount > commaCount && tabCount > semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const rows = parseCsv(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    delimiter,
    relax_column_count: true,
  }) as Array<Record<string, unknown>>;

  const records = rowsToSpreadsheetRecords(rows, 'Sheet1');
  const rawText = normalizeText(content);

  return {
    sheetCount: 1,
    pages: [
      {
        page_number: 1,
        sheet_name: 'Sheet1',
        extraction_source: 'csv',
        raw_text: rawText,
        is_scanned: false,
        processing_time_ms: Date.now() - start,
      },
    ],
    records,
    totalChars: rawText.length,
  };
}
