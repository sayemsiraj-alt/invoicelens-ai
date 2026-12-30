import { GoogleGenAI } from '@google/genai';
import { ExtractedInvoiceSchema, type ExtractedInvoice } from '../src/lib/types';

export const GEMINI_EXTRACTION_MODEL =
  process.env.GEMINI_EXTRACTION_MODEL?.trim() || 'gemini-3.5-flash-lite';
export const GEMINI_EMBEDDING_MODEL =
  process.env.GEMINI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-2';

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | undefined;

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

function getAiClient(): GoogleGenAI {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !key.trim()) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  if (!cachedClient || cachedKey !== key) {
    cachedClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedKey = key;
  }
  return cachedClient;
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|timeout|fetch failed)\b/i.test(
    msg
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 3, baseDelayMs = 800): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 250);
      const delay = baseDelayMs * Math.pow(2, attempt) + jitter;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

const INVOICE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    invoice_number: { type: ['string', 'null'], description: 'Exact invoice, PO, delivery note, or receipt identifier, or null if absent.' },
    po_number: { type: ['string', 'null'], description: 'Purchase Order (PO) reference number if present, or null.' },
    invoice_date: { type: ['string', 'null'], description: 'ISO date YYYY-MM-DD if visible, or null if absent.' },
    due_date: { type: ['string', 'null'], description: 'Payment due date in ISO YYYY-MM-DD if explicitly stated, or null.' },
    supplier_name: { type: ['string', 'null'], description: 'Vendor / seller organization name, or null if absent.' },
    customer_name: { type: ['string', 'null'], description: 'Bill-to / buyer organization name, or null if absent.' },
    subtotal: { type: ['number', 'null'], description: 'Subtotal before tax as a number, or null if absent.' },
    tax: { type: ['number', 'null'], description: 'Tax/VAT amount as a number, or null if absent.' },
    total: { type: ['number', 'null'], description: 'Final total amount due as a number, or null if absent.' },
    currency: { type: ['string', 'null'], description: '3-letter ISO currency code (e.g. USD, EUR, GBP, BDT), or null.' },
    line_items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          description: { type: ['string', 'null'] },
          quantity: { type: ['number', 'null'] },
          unit_price: { type: ['number', 'null'] },
          amount: { type: ['number', 'null'] },
          currency: { type: ['string', 'null'] },
          source_page: { type: ['integer', 'null'] },
          confidence: { type: ['number', 'null'] },
        },
        required: ['description', 'quantity', 'unit_price', 'amount', 'currency', 'source_page', 'confidence'],
      },
    },
    field_evidence: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          field: { type: 'string' },
          snippet: { type: ['string', 'null'] },
          page: { type: ['integer', 'null'] },
          confidence: { type: ['number', 'null'] },
        },
        required: ['field', 'snippet', 'page', 'confidence'],
      },
    },
    overall_confidence: {
      type: ['number', 'null'],
      description: 'Overall extraction confidence between 0.0 and 1.0.',
    },
  },
  required: [
    'invoice_number',
    'po_number',
    'invoice_date',
    'due_date',
    'supplier_name',
    'customer_name',
    'subtotal',
    'tax',
    'total',
    'currency',
    'line_items',
    'field_evidence',
    'overall_confidence',
  ],
};

const EXTRACTION_SYSTEM_INSTRUCTION = `You are a precision financial document extraction engine.
Rules:
1. Extract invoice/receipt fields strictly from the provided document text or image.
2. NEVER invent, guess, or fabricate missing values. Use null for any field not explicitly present in the source.
3. Return dates normalized to YYYY-MM-DD when unambiguously stated; otherwise null.
4. Return numeric values as plain JSON numbers (no currency symbols or commas).
5. Convert currency symbols to 3-letter ISO codes ($, US$ -> USD; € -> EUR; £ -> GBP; ৳, BDT, Tk -> BDT) only when explicitly shown.
6. For every non-null top-level field, include a concise verbatim snippet in field_evidence with its source page number and confidence (0.0 to 1.0).
7. Do NOT silently "fix" arithmetic errors in the source document; extract the exact numbers printed so downstream deterministic validation can catch discrepancies.`;

const DEFAULT_GEMINI_TIMEOUT_MS = 60_000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function extractStructuredInvoiceFromText(
  chunkText: string,
  context: { filename: string; chunkIndex: number; totalChunks: number; pageRangeLabel: string },
  timeoutMs = DEFAULT_GEMINI_TIMEOUT_MS
): Promise<{ extraction: ExtractedInvoice; rawJson: string; model: string }> {
  const ai = getAiClient();
  const prompt = `Document: ${context.filename}
Chunk: ${context.chunkIndex + 1} of ${context.totalChunks} (${context.pageRangeLabel})

Extract the structured invoice data from the following text. Use null for missing fields.

--- BEGIN DOCUMENT TEXT ---
${chunkText.slice(0, 48_000)}
--- END DOCUMENT TEXT ---`;

  const interaction = await withRetry(async () => {
    return withTimeout(
      ai.interactions.create({
        model: GEMINI_EXTRACTION_MODEL,
        system_instruction: EXTRACTION_SYSTEM_INSTRUCTION,
        input: prompt,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: INVOICE_JSON_SCHEMA,
        },
      }),
      timeoutMs,
      'Gemini structured extraction'
    );
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty response during structured extraction.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Gemini returned invalid JSON that failed to parse.');
  }

  const validated = ExtractedInvoiceSchema.parse(parsed);
  return { extraction: validated, rawJson: rawText, model: GEMINI_EXTRACTION_MODEL };
}

function buildOcrSchema() {
  return {
    type: 'object',
    properties: {
      ocr_text: {
        type: 'string',
        description: 'Full verbatim OCR transcription of visible text on the page/image, preserving lines.',
      },
      ocr_confidence: {
        type: ['number', 'null'],
        description: 'Estimated legibility/OCR confidence for this page between 0.0 and 1.0.',
      },
      ...INVOICE_JSON_SCHEMA.properties,
    },
    required: ['ocr_text', 'ocr_confidence', ...INVOICE_JSON_SCHEMA.required],
  };
}

function normalizePageNumberEvidence(extraction: ExtractedInvoice, pageNumber: number): ExtractedInvoice {
  return {
    ...extraction,
    field_evidence: extraction.field_evidence.map((ev) => ({
      ...ev,
      page: ev.page ?? pageNumber,
    })),
    line_items: extraction.line_items.map((item) => ({
      ...item,
      source_page: item.source_page ?? pageNumber,
    })),
  };
}

export async function runVisionOcrAndExtract(
  imageBase64: string,
  mimeType: string,
  filename: string,
  options: { pageNumber?: number; timeoutMs?: number } = {}
): Promise<{
  ocrText: string;
  ocrConfidence: number | null;
  extraction: ExtractedInvoice;
  rawJson: string;
  model: string;
}> {
  const ai = getAiClient();
  const pageNumber = options.pageNumber ?? 1;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const schemaWithOcr = buildOcrSchema();

  const interaction = await withRetry(async () => {
    return withTimeout(
      ai.interactions.create({
        model: GEMINI_EXTRACTION_MODEL,
        system_instruction:
          EXTRACTION_SYSTEM_INSTRUCTION +
          `\n8. First transcribe all legible text verbatim into ocr_text, rate overall legibility in ocr_confidence (0.0 to 1.0), then extract structured fields strictly from what is legible. Attach page number ${pageNumber} to evidence snippets and line items.`,
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: imageBase64,
          },
          {
            type: 'text',
            text: `Perform OCR and structured invoice extraction for "${filename}" (page ${pageNumber}). Never fabricate unreadable fields; use null.`,
          },
        ],
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: schemaWithOcr,
        },
      }),
      timeoutMs,
      `Gemini Vision OCR (page ${pageNumber})`
    );
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Gemini Vision returned an empty response.');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    throw new Error('Gemini Vision returned malformed JSON.');
  }

  const ocrText = typeof parsed.ocr_text === 'string' ? parsed.ocr_text : '';
  const ocrConfidence =
    typeof parsed.ocr_confidence === 'number' && Number.isFinite(parsed.ocr_confidence)
      ? Math.max(0, Math.min(1, parsed.ocr_confidence))
      : null;
  const extraction = normalizePageNumberEvidence(ExtractedInvoiceSchema.parse(parsed), pageNumber);
  return { ocrText, ocrConfidence, extraction, rawJson: rawText, model: GEMINI_EXTRACTION_MODEL };
}

/**
 * Secondary pure-JS fallback for scanned PDF pages when Ghostscript rendering fails:
 * accepts a single-page PDF buffer created with pdf-lib and sends it as a document input
 * to Gemini Interactions API for OCR and structured extraction.
 */
export async function runPdfPageOcrAndExtract(
  pdfPageBase64: string,
  filename: string,
  pageNumber: number,
  timeoutMs = DEFAULT_GEMINI_TIMEOUT_MS
): Promise<{
  ocrText: string;
  ocrConfidence: number | null;
  extraction: ExtractedInvoice;
  rawJson: string;
  model: string;
}> {
  const ai = getAiClient();
  const schemaWithOcr = buildOcrSchema();

  const interaction = await withRetry(async () => {
    return withTimeout(
      ai.interactions.create({
        model: GEMINI_EXTRACTION_MODEL,
        system_instruction:
          EXTRACTION_SYSTEM_INSTRUCTION +
          `\n8. First transcribe all legible text verbatim into ocr_text, rate legibility in ocr_confidence (0.0 to 1.0), then extract structured fields strictly from what is legible. Attach page number ${pageNumber} to evidence snippets and line items.`,
        input: [
          {
            type: 'document',
            mime_type: 'application/pdf',
            data: pdfPageBase64,
          },
          {
            type: 'text',
            text: `Perform OCR and structured invoice extraction for scanned PDF "${filename}" page ${pageNumber}. Never fabricate unreadable fields; use null.`,
          },
        ],
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: schemaWithOcr,
        },
      }),
      timeoutMs,
      `Gemini PDF-page OCR fallback (page ${pageNumber})`
    );
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Gemini PDF OCR fallback returned an empty response.');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    throw new Error('Gemini PDF OCR fallback returned malformed JSON.');
  }

  const ocrText = typeof parsed.ocr_text === 'string' ? parsed.ocr_text : '';
  const ocrConfidence =
    typeof parsed.ocr_confidence === 'number' && Number.isFinite(parsed.ocr_confidence)
      ? Math.max(0, Math.min(1, parsed.ocr_confidence))
      : null;
  const extraction = normalizePageNumberEvidence(ExtractedInvoiceSchema.parse(parsed), pageNumber);
  return { ocrText, ocrConfidence, extraction, rawJson: rawText, model: GEMINI_EXTRACTION_MODEL };
}

export async function generateEmbedding(text: string): Promise<{ vector: number[]; model: string }> {
  const ai = getAiClient();
  const normalized = text.replace(/\s+/g, ' ').trim().slice(0, 8000);
  if (!normalized) {
    throw new Error('Cannot embed empty text.');
  }

  const result = await withRetry(async () => {
    return ai.models.embedContent({
      model: GEMINI_EMBEDDING_MODEL,
      contents: [normalized],
    });
  }, 2, 600);

  const values = result.embeddings?.[0]?.values;
  if (!values || values.length === 0) {
    throw new Error('Embedding API returned an empty vector.');
  }
  return { vector: values, model: GEMINI_EMBEDDING_MODEL };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Merges chunk-level extractions from multi-page PDFs without inventing fields.
 */
export function mergeChunkExtractions(chunks: ExtractedInvoice[]): ExtractedInvoice {
  if (chunks.length === 0) {
    return ExtractedInvoiceSchema.parse({});
  }
  if (chunks.length === 1) return chunks[0];

  const pickFirst = <K extends keyof ExtractedInvoice>(key: K): ExtractedInvoice[K] => {
    for (const c of chunks) {
      const v = c[key];
      if (v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '')) {
        return v;
      }
    }
    return null as ExtractedInvoice[K];
  };

  // Prefer last non-null subtotal/tax/total because multi-page invoices typically print totals on the final page
  const pickLast = <K extends 'subtotal' | 'tax' | 'total'>(key: K): number | null => {
    for (let i = chunks.length - 1; i >= 0; i--) {
      const v = chunks[i][key];
      if (v !== null && v !== undefined && Number.isFinite(v)) return v;
    }
    return null;
  };

  const allLineItems = chunks.flatMap((c) => c.line_items ?? []);
  const allEvidence = chunks.flatMap((c) => c.field_evidence ?? []);
  const confidences = chunks
    .map((c) => c.overall_confidence)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const avgConfidence =
    confidences.length > 0
      ? Math.round((confidences.reduce((s, n) => s + n, 0) / confidences.length) * 1000) / 1000
      : null;

  return {
    invoice_number: pickFirst('invoice_number'),
    po_number: pickFirst('po_number'),
    invoice_date: pickFirst('invoice_date'),
    due_date: pickFirst('due_date'),
    supplier_name: pickFirst('supplier_name'),
    customer_name: pickFirst('customer_name'),
    subtotal: pickLast('subtotal'),
    tax: pickLast('tax'),
    total: pickLast('total'),
    currency: pickFirst('currency'),
    line_items: allLineItems,
    field_evidence: allEvidence,
    overall_confidence: avgConfidence,
  };
}
