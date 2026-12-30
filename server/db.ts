import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataDir } from './fileSecurity';
import { computeApAgingAndSpend } from '../src/lib/aging';
import { normalizeCurrencyCode } from '../src/lib/format';
import type {
  AccountingExportFormat,
  ApprovalAction,
  ApprovalHistoryRecord,
  ApprovalStatus,
  AuditLogRecord,
  CorrectionHistoryRecord,
  CrossVerificationRecord,
  DashboardSummary,
  DocumentCategory,
  DocumentPageRecord,
  DocumentRecord,
  DocumentStatus,
  DocumentType,
  ExportLogRecord,
  ExtractionRecord,
  FieldEvidence,
  ImapConfigPublic,
  LineItem,
  PaymentStatus,
  ProcessingJobRecord,
  SpreadsheetRecord,
  SystemSettings,
  ThreeWaySummary,
  UserRole,
  ValidationIssue,
} from '../src/lib/types';
import type { ImapConfigStored } from './imapClient';

export const DEFAULT_SETTINGS: SystemSettings = {
  max_file_size_mb: 500,
  pdf_chunk_pages: 5,
  worker_concurrency: 2,
  max_retries: 3,
  confidence_threshold: 0.72,
  numeric_tolerance: 0.01,
  ocr_preprocess_enabled: true,
  auto_embed_on_extract: true,
};

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dbPath = path.resolve(getDataDir(), 'docintel.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  dbInstance = db;
  return db;
}

export function withTransaction<T>(fn: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      file_type TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      sheet_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'uploaded',
      extraction_method TEXT,
      quality_score REAL,
      quality_notes TEXT,
      needs_manual_review INTEGER NOT NULL DEFAULT 0,
      error_code TEXT,
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      processing_time_ms INTEGER,
      uploaded_by TEXT NOT NULL DEFAULT 'Reviewer',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
    CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(file_type);
    CREATE INDEX IF NOT EXISTS idx_documents_sha256 ON documents(sha256);
    CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at DESC);

    CREATE TABLE IF NOT EXISTS document_pages (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      sheet_name TEXT,
      extraction_source TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      char_count INTEGER NOT NULL DEFAULT 0,
      is_scanned INTEGER NOT NULL DEFAULT 0,
      confidence REAL,
      ocr_engine TEXT,
      processing_time_ms INTEGER,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_pages_doc ON document_pages(document_id, page_number);

    CREATE TABLE IF NOT EXISTS extraction_results (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL UNIQUE,
      invoice_number TEXT,
      invoice_date TEXT,
      supplier_name TEXT,
      customer_name TEXT,
      subtotal REAL,
      tax REAL,
      total REAL,
      currency TEXT,
      overall_confidence REAL,
      field_evidence_json TEXT NOT NULL DEFAULT '[]',
      line_items_json TEXT NOT NULL DEFAULT '[]',
      spreadsheet_records_json TEXT NOT NULL DEFAULT '[]',
      model_used TEXT,
      raw_response_json TEXT,
      chunks_processed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_extractions_inv_num ON extraction_results(invoice_number);
    CREATE INDEX IF NOT EXISTS idx_extractions_supplier ON extraction_results(supplier_name);

    CREATE TABLE IF NOT EXISTS validation_issues (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      field TEXT NOT NULL,
      message TEXT NOT NULL,
      expected_value TEXT,
      actual_value TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolved_by TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_validation_doc ON validation_issues(document_id);
    CREATE INDEX IF NOT EXISTS idx_validation_resolved ON validation_issues(resolved, severity);

    CREATE TABLE IF NOT EXISTS processing_jobs (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      stage TEXT NOT NULL DEFAULT 'Queued',
      progress INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      error_message TEXT,
      started_at TEXT,
      completed_at TEXT,
      duration_ms INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status ON processing_jobs(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_doc ON processing_jobs(document_id);

    CREATE TABLE IF NOT EXISTS correction_history (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      field_name TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      reason TEXT,
      corrected_by TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_corrections_doc ON correction_history(document_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS document_embeddings (
      document_id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      vector_json TEXT NOT NULL,
      text_preview TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cross_verifications (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      left_document_id TEXT NOT NULL,
      left_filename TEXT NOT NULL,
      right_document_id TEXT NOT NULL,
      right_filename TEXT NOT NULL,
      summary_status TEXT NOT NULL,
      match_count INTEGER NOT NULL DEFAULT 0,
      mismatch_count INTEGER NOT NULL DEFAULT 0,
      missing_count INTEGER NOT NULL DEFAULT 0,
      field_comparisons_json TEXT NOT NULL DEFAULT '[]',
      record_matches_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_verifications_created ON cross_verifications(created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      actor TEXT NOT NULL,
      role TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS approval_history (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      from_status TEXT NOT NULL,
      to_status TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      role TEXT NOT NULL,
      comment TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_approval_doc ON approval_history(document_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS export_logs (
      id TEXT PRIMARY KEY,
      format TEXT NOT NULL,
      filename TEXT NOT NULL,
      document_ids_json TEXT NOT NULL,
      document_count INTEGER NOT NULL DEFAULT 0,
      exported_by TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_exports_created ON export_logs(created_at DESC);
  `);

  const addColIfMissing = (table: string, col: string, defSql: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql};`);
    }
  };

  // Safe additive migrations for pre-existing SQLite DBs
  addColIfMissing('document_pages', 'confidence', 'REAL');
  addColIfMissing('document_pages', 'ocr_engine', 'TEXT');

  addColIfMissing('documents', 'doc_category', "TEXT NOT NULL DEFAULT 'invoice'");
  addColIfMissing('documents', 'approval_status', "TEXT NOT NULL DEFAULT 'draft'");
  addColIfMissing('documents', 'approval_updated_by', 'TEXT');
  addColIfMissing('documents', 'approval_updated_at', 'TEXT');
  addColIfMissing('documents', 'payment_status', "TEXT NOT NULL DEFAULT 'unpaid'");
  addColIfMissing('documents', 'paid_at', 'TEXT');
  addColIfMissing('documents', 'snoozed_until', 'TEXT');
  addColIfMissing('documents', 'source_email_metadata_json', 'TEXT');

  addColIfMissing('extraction_results', 'po_number', 'TEXT');
  addColIfMissing('extraction_results', 'due_date', 'TEXT');

  addColIfMissing('cross_verifications', 'third_document_id', 'TEXT');
  addColIfMissing('cross_verifications', 'third_filename', 'TEXT');
  addColIfMissing('cross_verifications', 'three_way_summary_json', 'TEXT');

  db.exec(
    `UPDATE documents SET doc_category = 'spreadsheet'
     WHERE file_type IN ('xlsx', 'xls', 'csv') AND doc_category = 'invoice';`
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getSettings(): SystemSettings {
  const db = getDb();
  const row = db
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get('system_settings') as { value_json: string } | undefined;
  if (!row) return { ...DEFAULT_SETTINGS };
  const settings = { ...DEFAULT_SETTINGS, ...safeParseJson<Partial<SystemSettings>>(row.value_json, {}) };
  // One-time migration: raise the previous 100/150 MB upload ceiling to 500 MB
  // so 1000-page scanned PDFs fit. Marker prevents overriding a later manual choice.
  const migrated = db
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get('upload_limit_500_migrated') as { value_json: string } | undefined;
  if (!migrated) {
    if (settings.max_file_size_mb <= 150) settings.max_file_size_mb = 500;
    const upsert = db.prepare(
      `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    );
    upsert.run('system_settings', JSON.stringify(settings), nowIso());
    upsert.run('upload_limit_500_migrated', 'true', nowIso());
  }
  return settings;
}

export function saveSettings(patch: Partial<SystemSettings>): SystemSettings {
  const merged: SystemSettings = { ...getSettings(), ...patch };
  const db = getDb();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run('system_settings', JSON.stringify(merged), nowIso());
  return merged;
}

export function addAuditLog(
  action: string,
  entityType: string,
  entityId: string | null,
  actor: string,
  role: UserRole,
  details: Record<string, unknown> = {}
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (id, action, entity_type, entity_id, actor, role, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    action,
    entityType,
    entityId,
    actor,
    role,
    JSON.stringify(details),
    nowIso()
  );
}

export function inferDefaultCategory(fileType: DocumentType, originalName: string): DocumentCategory {
  if (fileType === 'xlsx' || fileType === 'xls' || fileType === 'csv') return 'spreadsheet';
  const lower = originalName.toLowerCase();
  if (/\b(po|purchase[_ -]?order)\b/.test(lower)) return 'purchase_order';
  if (/\b(grn|delivery[_ -]?note|packing[_ -]?slip|goods[_ -]?receipt)\b/.test(lower)) return 'delivery_note';
  return 'invoice';
}

export function insertDocument(input: {
  id?: string;
  filename: string;
  original_name: string;
  file_type: DocumentType;
  mime_type: string;
  file_size: number;
  sha256: string;
  status?: DocumentStatus;
  error_code?: string | null;
  error_message?: string | null;
  uploaded_by?: string;
  doc_category?: DocumentCategory;
  approval_status?: ApprovalStatus;
  payment_status?: PaymentStatus;
  source_email_metadata?: DocumentRecord['source_email_metadata'];
}): DocumentRecord {
  const db = getDb();
  const id = input.id ?? crypto.randomUUID();
  const ts = nowIso();
  const docCategory = input.doc_category ?? inferDefaultCategory(input.file_type, input.original_name);
  db.prepare(
    `INSERT INTO documents (
      id, filename, original_name, file_type, mime_type, file_size, sha256,
      page_count, sheet_count, status, needs_manual_review, error_code, error_message,
      retry_count, uploaded_by, doc_category, approval_status, payment_status,
      source_email_metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.filename,
    input.original_name,
    input.file_type,
    input.mime_type,
    input.file_size,
    input.sha256,
    input.status ?? 'uploaded',
    input.error_code ?? null,
    input.error_message ?? null,
    input.uploaded_by ?? 'Reviewer',
    docCategory,
    input.approval_status ?? 'draft',
    input.payment_status ?? 'unpaid',
    input.source_email_metadata ? JSON.stringify(input.source_email_metadata) : null,
    ts,
    ts
  );
  return getDocumentById(id)!;
}

export function updateDocument(
  id: string,
  patch: Partial<{
    page_count: number;
    sheet_count: number;
    status: DocumentStatus;
    extraction_method: string | null;
    quality_score: number | null;
    quality_notes: string | null;
    needs_manual_review: boolean;
    error_code: string | null;
    error_message: string | null;
    retry_count: number;
    processing_time_ms: number | null;
    doc_category: DocumentCategory;
    approval_status: ApprovalStatus;
    approval_updated_by: string | null;
    approval_updated_at: string | null;
    payment_status: PaymentStatus;
    paid_at: string | null;
    snoozed_until: string | null;
  }>
): void {
  const fields: string[] = [];
  const params: Array<string | number | null> = [];

  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    fields.push(`${k} = ?`);
    params.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  params.push(nowIso());
  params.push(id);

  getDb()
    .prepare(`UPDATE documents SET ${fields.join(', ')} WHERE id = ?`)
    .run(...params);
}

function mapDocumentRow(row: Record<string, unknown>): DocumentRecord {
  return {
    id: String(row.id),
    filename: String(row.filename),
    original_name: String(row.original_name),
    file_type: String(row.file_type) as DocumentType,
    mime_type: String(row.mime_type),
    file_size: Number(row.file_size),
    sha256: String(row.sha256),
    page_count: Number(row.page_count ?? 0),
    sheet_count: Number(row.sheet_count ?? 0),
    status: String(row.status) as DocumentStatus,
    extraction_method: (row.extraction_method as string | null) ?? null,
    quality_score: row.quality_score !== null && row.quality_score !== undefined ? Number(row.quality_score) : null,
    quality_notes: (row.quality_notes as string | null) ?? null,
    needs_manual_review: Boolean(row.needs_manual_review),
    error_code: (row.error_code as string | null) ?? null,
    error_message: (row.error_message as string | null) ?? null,
    retry_count: Number(row.retry_count ?? 0),
    processing_time_ms:
      row.processing_time_ms !== null && row.processing_time_ms !== undefined
        ? Number(row.processing_time_ms)
        : null,
    uploaded_by: String(row.uploaded_by ?? 'Reviewer'),
    doc_category: (row.doc_category ? String(row.doc_category) : 'invoice') as DocumentCategory,
    approval_status: (row.approval_status ? String(row.approval_status) : 'draft') as ApprovalStatus,
    approval_updated_by: (row.approval_updated_by as string | null) ?? null,
    approval_updated_at: (row.approval_updated_at as string | null) ?? null,
    payment_status: (row.payment_status ? String(row.payment_status) : 'unpaid') as PaymentStatus,
    paid_at: (row.paid_at as string | null) ?? null,
    snoozed_until: (row.snoozed_until as string | null) ?? null,
    source_email_metadata: safeParseJson<DocumentRecord['source_email_metadata']>(
      row.source_email_metadata_json as string,
      null
    ),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    invoice_number: (row.invoice_number as string | null) ?? null,
    po_number: (row.po_number as string | null) ?? null,
    supplier_name: (row.supplier_name as string | null) ?? null,
    customer_name: (row.customer_name as string | null) ?? null,
    invoice_date: (row.invoice_date as string | null) ?? null,
    due_date: (row.due_date as string | null) ?? null,
    subtotal: row.subtotal !== null && row.subtotal !== undefined ? Number(row.subtotal) : null,
    tax: row.tax !== null && row.tax !== undefined ? Number(row.tax) : null,
    total: row.total !== null && row.total !== undefined ? Number(row.total) : null,
    currency: (row.currency as string | null) ?? null,
    overall_confidence:
      row.overall_confidence !== null && row.overall_confidence !== undefined
        ? Number(row.overall_confidence)
        : null,
    validation_error_count:
      row.validation_error_count !== undefined ? Number(row.validation_error_count) : undefined,
    validation_warning_count:
      row.validation_warning_count !== undefined ? Number(row.validation_warning_count) : undefined,
    has_embedding: row.has_embedding !== undefined ? Boolean(row.has_embedding) : undefined,
  };
}

export function getDocumentById(id: string): DocumentRecord | null {
  const row = getDb()
    .prepare(
      `SELECT d.*,
              e.invoice_number, e.po_number, e.supplier_name, e.customer_name, e.invoice_date, e.due_date,
              e.subtotal, e.tax, e.total, e.currency, e.overall_confidence,
              (SELECT COUNT(*) FROM validation_issues v WHERE v.document_id = d.id AND v.resolved = 0 AND v.severity = 'error') AS validation_error_count,
              (SELECT COUNT(*) FROM validation_issues v WHERE v.document_id = d.id AND v.resolved = 0 AND v.severity = 'warning') AS validation_warning_count,
              (SELECT COUNT(*) FROM document_embeddings emb WHERE emb.document_id = d.id) AS has_embedding
       FROM documents d
       LEFT JOIN extraction_results e ON e.document_id = d.id
       WHERE d.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapDocumentRow(row) : null;
}

export function listDocuments(opts: {
  status?: string;
  fileType?: string;
  approvalStatus?: string;
  docCategory?: string;
  search?: string;
  sortBy?: 'created_at' | 'original_name' | 'total' | 'status' | 'file_size';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
} = {}): { items: DocumentRecord[]; total: number } {
  const db = getDb();
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (opts.status && opts.status !== 'all') {
    where.push('d.status = ?');
    params.push(opts.status);
  }
  if (opts.fileType && opts.fileType !== 'all') {
    where.push('d.file_type = ?');
    params.push(opts.fileType);
  }
  if (opts.approvalStatus && opts.approvalStatus !== 'all') {
    where.push('d.approval_status = ?');
    params.push(opts.approvalStatus);
  }
  if (opts.docCategory && opts.docCategory !== 'all') {
    where.push('d.doc_category = ?');
    params.push(opts.docCategory);
  }
  if (opts.search && opts.search.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push(
      '(d.original_name LIKE ? OR COALESCE(e.invoice_number, \'\') LIKE ? OR COALESCE(e.po_number, \'\') LIKE ? OR COALESCE(e.supplier_name, \'\') LIKE ? OR COALESCE(e.customer_name, \'\') LIKE ?)'
    );
    params.push(q, q, q, q, q);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const sortMap: Record<string, string> = {
    created_at: 'd.created_at',
    original_name: 'd.original_name',
    total: 'COALESCE(e.total, -1)',
    status: 'd.status',
    file_size: 'd.file_size',
  };
  const sortCol = sortMap[opts.sortBy ?? 'created_at'] ?? 'd.created_at';
  const sortDir = opts.sortDir === 'asc' ? 'ASC' : 'DESC';
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM documents d
       LEFT JOIN extraction_results e ON e.document_id = d.id
       ${whereSql}`
    )
    .get(...params) as { cnt: number };

  const rows = db
    .prepare(
      `SELECT d.*,
              e.invoice_number, e.po_number, e.supplier_name, e.customer_name, e.invoice_date, e.due_date,
              e.subtotal, e.tax, e.total, e.currency, e.overall_confidence,
              (SELECT COUNT(*) FROM validation_issues v WHERE v.document_id = d.id AND v.resolved = 0 AND v.severity = 'error') AS validation_error_count,
              (SELECT COUNT(*) FROM validation_issues v WHERE v.document_id = d.id AND v.resolved = 0 AND v.severity = 'warning') AS validation_warning_count,
              (SELECT COUNT(*) FROM document_embeddings emb WHERE emb.document_id = d.id) AS has_embedding
       FROM documents d
       LEFT JOIN extraction_results e ON e.document_id = d.id
       ${whereSql}
       ORDER BY ${sortCol} ${sortDir}
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as Array<Record<string, unknown>>;

  return { items: rows.map(mapDocumentRow), total: Number(countRow.cnt) };
}

export function deleteDocument(id: string): DocumentRecord | null {
  const existing = getDocumentById(id);
  if (!existing) return null;
  getDb().prepare('DELETE FROM documents WHERE id = ?').run(id);
  return existing;
}

export function replaceDocumentPages(
  documentId: string,
  pages: Array<{
    page_number: number;
    sheet_name?: string | null;
    extraction_source: DocumentPageRecord['extraction_source'];
    raw_text: string;
    is_scanned: boolean;
    confidence?: number | null;
    ocr_engine?: string | null;
    processing_time_ms?: number | null;
  }>
): void {
  withTransaction(() => {
    const db = getDb();
    db.prepare('DELETE FROM document_pages WHERE document_id = ?').run(documentId);
    const stmt = db.prepare(
      `INSERT INTO document_pages (
        id, document_id, page_number, sheet_name, extraction_source,
        raw_text, char_count, is_scanned, confidence, ocr_engine, processing_time_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of pages) {
      stmt.run(
        crypto.randomUUID(),
        documentId,
        p.page_number,
        p.sheet_name ?? null,
        p.extraction_source,
        p.raw_text,
        p.raw_text.length,
        p.is_scanned ? 1 : 0,
        p.confidence ?? null,
        p.ocr_engine ?? null,
        p.processing_time_ms ?? null
      );
    }
  });
}

export function getDocumentPages(
  documentId: string,
  limit = 20,
  offset = 0
): { items: DocumentPageRecord[]; total: number } {
  const db = getDb();
  const totalRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM document_pages WHERE document_id = ?')
    .get(documentId) as { cnt: number };
  const rows = db
    .prepare(
      `SELECT * FROM document_pages WHERE document_id = ? ORDER BY page_number ASC LIMIT ? OFFSET ?`
    )
    .all(documentId, Math.min(limit, 100), Math.max(offset, 0)) as Array<Record<string, unknown>>;

  return {
    total: Number(totalRow.cnt),
    items: rows.map((r) => ({
      id: String(r.id),
      document_id: String(r.document_id),
      page_number: Number(r.page_number),
      sheet_name: (r.sheet_name as string | null) ?? null,
      extraction_source: String(r.extraction_source) as DocumentPageRecord['extraction_source'],
      raw_text: String(r.raw_text),
      char_count: Number(r.char_count),
      is_scanned: Boolean(r.is_scanned),
      confidence: r.confidence !== null && r.confidence !== undefined ? Number(r.confidence) : null,
      ocr_engine: (r.ocr_engine as string | null) ?? null,
      processing_time_ms:
        r.processing_time_ms !== null && r.processing_time_ms !== undefined
          ? Number(r.processing_time_ms)
          : null,
    })),
  };
}

export function upsertExtractionResult(input: {
  document_id: string;
  invoice_number: string | null;
  po_number?: string | null;
  invoice_date: string | null;
  due_date?: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  overall_confidence: number | null;
  field_evidence: FieldEvidence[];
  line_items: LineItem[];
  spreadsheet_records: SpreadsheetRecord[];
  model_used: string | null;
  raw_response_json: string | null;
  chunks_processed: number;
}): ExtractionRecord {
  const db = getDb();
  const ts = nowIso();
  const existing = db
    .prepare('SELECT id, created_at FROM extraction_results WHERE document_id = ?')
    .get(input.document_id) as { id: string; created_at: string } | undefined;

  const id = existing?.id ?? crypto.randomUUID();
  const createdAt = existing?.created_at ?? ts;

  db.prepare(
    `INSERT INTO extraction_results (
      id, document_id, invoice_number, po_number, invoice_date, due_date, supplier_name, customer_name,
      subtotal, tax, total, currency, overall_confidence, field_evidence_json,
      line_items_json, spreadsheet_records_json, model_used, raw_response_json,
      chunks_processed, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(document_id) DO UPDATE SET
      invoice_number = excluded.invoice_number,
      po_number = excluded.po_number,
      invoice_date = excluded.invoice_date,
      due_date = excluded.due_date,
      supplier_name = excluded.supplier_name,
      customer_name = excluded.customer_name,
      subtotal = excluded.subtotal,
      tax = excluded.tax,
      total = excluded.total,
      currency = excluded.currency,
      overall_confidence = excluded.overall_confidence,
      field_evidence_json = excluded.field_evidence_json,
      line_items_json = excluded.line_items_json,
      spreadsheet_records_json = excluded.spreadsheet_records_json,
      model_used = excluded.model_used,
      raw_response_json = excluded.raw_response_json,
      chunks_processed = excluded.chunks_processed,
      updated_at = excluded.updated_at`
  ).run(
    id,
    input.document_id,
    input.invoice_number,
    input.po_number ?? null,
    input.invoice_date,
    input.due_date ?? null,
    input.supplier_name,
    input.customer_name,
    input.subtotal,
    input.tax,
    input.total,
    input.currency,
    input.overall_confidence,
    JSON.stringify(input.field_evidence ?? []),
    JSON.stringify(input.line_items ?? []),
    JSON.stringify(input.spreadsheet_records ?? []),
    input.model_used,
    input.raw_response_json,
    input.chunks_processed,
    createdAt,
    ts
  );

  return getExtractionByDocumentId(input.document_id)!;
}

export function getExtractionByDocumentId(documentId: string): ExtractionRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM extraction_results WHERE document_id = ?')
    .get(documentId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    document_id: String(row.document_id),
    invoice_number: (row.invoice_number as string | null) ?? null,
    po_number: (row.po_number as string | null) ?? null,
    invoice_date: (row.invoice_date as string | null) ?? null,
    due_date: (row.due_date as string | null) ?? null,
    supplier_name: (row.supplier_name as string | null) ?? null,
    customer_name: (row.customer_name as string | null) ?? null,
    subtotal: row.subtotal !== null && row.subtotal !== undefined ? Number(row.subtotal) : null,
    tax: row.tax !== null && row.tax !== undefined ? Number(row.tax) : null,
    total: row.total !== null && row.total !== undefined ? Number(row.total) : null,
    currency: (row.currency as string | null) ?? null,
    overall_confidence:
      row.overall_confidence !== null && row.overall_confidence !== undefined
        ? Number(row.overall_confidence)
        : null,
    field_evidence: safeParseJson<FieldEvidence[]>(row.field_evidence_json as string, []),
    line_items: safeParseJson<LineItem[]>(row.line_items_json as string, []),
    spreadsheet_records: safeParseJson<SpreadsheetRecord[]>(
      row.spreadsheet_records_json as string,
      []
    ),
    model_used: (row.model_used as string | null) ?? null,
    raw_response_json: (row.raw_response_json as string | null) ?? null,
    chunks_processed: Number(row.chunks_processed ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function replaceValidationIssues(
  documentId: string,
  issues: Array<{
    category: ValidationIssue['category'];
    severity: ValidationIssue['severity'];
    field: string;
    message: string;
    expected_value: string | null;
    actual_value: string | null;
  }>
): void {
  withTransaction(() => {
    const db = getDb();
    db.prepare('DELETE FROM validation_issues WHERE document_id = ?').run(documentId);
    const stmt = db.prepare(
      `INSERT INTO validation_issues (
        id, document_id, category, severity, field, message,
        expected_value, actual_value, resolved, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    );
    const ts = nowIso();
    for (const issue of issues) {
      stmt.run(
        crypto.randomUUID(),
        documentId,
        issue.category,
        issue.severity,
        issue.field,
        issue.message,
        issue.expected_value,
        issue.actual_value,
        ts
      );
    }
  });
}

export function listValidationIssues(opts: {
  documentId?: string;
  severity?: string;
  category?: string;
  approvalStatus?: string;
  resolved?: 'all' | 'open' | 'resolved';
  limit?: number;
} = {}): ValidationIssue[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (opts.documentId) {
    where.push('v.document_id = ?');
    params.push(opts.documentId);
  }
  if (opts.severity && opts.severity !== 'all') {
    where.push('v.severity = ?');
    params.push(opts.severity);
  }
  if (opts.category && opts.category !== 'all') {
    where.push('v.category = ?');
    params.push(opts.category);
  }
  if (opts.approvalStatus && opts.approvalStatus !== 'all') {
    where.push('d.approval_status = ?');
    params.push(opts.approvalStatus);
  }
  if (opts.resolved === 'open') {
    where.push('v.resolved = 0');
  } else if (opts.resolved === 'resolved') {
    where.push('v.resolved = 1');
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);

  const rows = getDb()
    .prepare(
      `SELECT v.*, d.original_name AS filename, d.approval_status, d.doc_category, e.invoice_number
       FROM validation_issues v
       JOIN documents d ON d.id = v.document_id
       LEFT JOIN extraction_results e ON e.document_id = v.document_id
       ${whereSql}
       ORDER BY v.resolved ASC,
                CASE v.severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END ASC,
                v.created_at DESC
       LIMIT ?`
    )
    .all(...params, limit) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    document_id: String(r.document_id),
    filename: r.filename ? String(r.filename) : undefined,
    invoice_number: (r.invoice_number as string | null) ?? null,
    approval_status: (r.approval_status ? String(r.approval_status) : 'draft') as ApprovalStatus,
    doc_category: (r.doc_category ? String(r.doc_category) : 'invoice') as DocumentCategory,
    category: String(r.category) as ValidationIssue['category'],
    severity: String(r.severity) as ValidationIssue['severity'],
    field: String(r.field),
    message: String(r.message),
    expected_value: (r.expected_value as string | null) ?? null,
    actual_value: (r.actual_value as string | null) ?? null,
    resolved: Boolean(r.resolved),
    resolved_by: (r.resolved_by as string | null) ?? null,
    resolved_at: (r.resolved_at as string | null) ?? null,
    created_at: String(r.created_at),
  }));
}

export function resolveValidationIssue(issueId: string, actor: string, resolved: boolean): ValidationIssue | null {
  const db = getDb();
  const ts = resolved ? nowIso() : null;
  db.prepare(
    `UPDATE validation_issues SET resolved = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`
  ).run(resolved ? 1 : 0, resolved ? actor : null, ts, issueId);
  const row = db
    .prepare(
      `SELECT v.*, d.original_name AS filename, d.approval_status, d.doc_category, e.invoice_number
       FROM validation_issues v
       JOIN documents d ON d.id = v.document_id
       LEFT JOIN extraction_results e ON e.document_id = v.document_id
       WHERE v.id = ?`
    )
    .get(issueId) as Record<string, unknown> | undefined;
  if (!row) return null;

  // Update parent document needs_manual_review flag
  const docId = String(row.document_id);
  const openCount = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM validation_issues WHERE document_id = ? AND resolved = 0 AND severity IN ('error', 'warning')`
    )
    .get(docId) as { cnt: number };
  const doc = getDocumentById(docId);
  if (doc && doc.status !== 'failed' && doc.status !== 'queued' && doc.status !== 'processing') {
    updateDocument(docId, {
      needs_manual_review: Number(openCount.cnt) > 0,
      status: Number(openCount.cnt) > 0 ? 'needs_review' : 'completed',
    });
  }

  return {
    id: String(row.id),
    document_id: docId,
    filename: row.filename ? String(row.filename) : undefined,
    invoice_number: (row.invoice_number as string | null) ?? null,
    approval_status: (row.approval_status ? String(row.approval_status) : 'draft') as ApprovalStatus,
    doc_category: (row.doc_category ? String(row.doc_category) : 'invoice') as DocumentCategory,
    category: String(row.category) as ValidationIssue['category'],
    severity: String(row.severity) as ValidationIssue['severity'],
    field: String(row.field),
    message: String(row.message),
    expected_value: (row.expected_value as string | null) ?? null,
    actual_value: (row.actual_value as string | null) ?? null,
    resolved: Boolean(row.resolved),
    resolved_by: (row.resolved_by as string | null) ?? null,
    resolved_at: (row.resolved_at as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

export function createProcessingJob(documentId: string, maxAttempts = 3): ProcessingJobRecord {
  const id = crypto.randomUUID();
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO processing_jobs (
        id, document_id, status, stage, progress, attempts, max_attempts, created_at
      ) VALUES (?, ?, 'queued', 'Queued for processing', 0, 0, ?, ?)`
    )
    .run(id, documentId, maxAttempts, ts);
  return getJobById(id)!;
}

export function updateProcessingJob(
  id: string,
  patch: Partial<{
    status: ProcessingJobRecord['status'];
    stage: string;
    progress: number;
    attempts: number;
    error_message: string | null;
    started_at: string | null;
    completed_at: string | null;
    duration_ms: number | null;
  }>
): void {
  const fields: string[] = [];
  const params: Array<string | number | null> = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    fields.push(`${k} = ?`);
    params.push(v);
  }
  if (fields.length === 0) return;
  params.push(id);
  getDb()
    .prepare(`UPDATE processing_jobs SET ${fields.join(', ')} WHERE id = ?`)
    .run(...params);
}

export function getJobById(id: string): ProcessingJobRecord | null {
  const r = getDb()
    .prepare(
      `SELECT j.*, d.original_name AS filename, d.file_type, d.error_code
       FROM processing_jobs j
       JOIN documents d ON d.id = j.document_id
       WHERE j.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!r) return null;
  return mapJobRow(r);
}

function mapJobRow(r: Record<string, unknown>): ProcessingJobRecord {
  return {
    id: String(r.id),
    document_id: String(r.document_id),
    filename: r.filename ? String(r.filename) : undefined,
    file_type: r.file_type ? (String(r.file_type) as DocumentType) : undefined,
    error_code: (r.error_code as string | null) ?? null,
    status: String(r.status) as ProcessingJobRecord['status'],
    stage: String(r.stage),
    progress: Number(r.progress ?? 0),
    attempts: Number(r.attempts ?? 0),
    max_attempts: Number(r.max_attempts ?? 3),
    error_message: (r.error_message as string | null) ?? null,
    started_at: (r.started_at as string | null) ?? null,
    completed_at: (r.completed_at as string | null) ?? null,
    duration_ms: r.duration_ms !== null && r.duration_ms !== undefined ? Number(r.duration_ms) : null,
    created_at: String(r.created_at),
  };
}

export function listProcessingJobs(status?: string, limit = 100): ProcessingJobRecord[] {
  const where = status && status !== 'all' ? 'WHERE j.status = ?' : '';
  const params = status && status !== 'all' ? [status, limit] : [limit];
  const rows = getDb()
    .prepare(
      `SELECT j.*, d.original_name AS filename, d.file_type, d.error_code
       FROM processing_jobs j
       JOIN documents d ON d.id = j.document_id
       ${where}
       ORDER BY j.created_at DESC
       LIMIT ?`
    )
    .all(...params) as Array<Record<string, unknown>>;
  return rows.map(mapJobRow);
}

export function listIncompleteJobs(): ProcessingJobRecord[] {
  const rows = getDb()
    .prepare(
      `SELECT j.*, d.original_name AS filename, d.file_type, d.error_code
       FROM processing_jobs j
       JOIN documents d ON d.id = j.document_id
       WHERE j.status IN ('queued', 'running')
       ORDER BY j.created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapJobRow);
}

export function addCorrectionHistory(entry: {
  document_id: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  corrected_by: string;
  role: UserRole;
}): CorrectionHistoryRecord {
  const id = crypto.randomUUID();
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO correction_history (
        id, document_id, field_name, old_value, new_value, reason, corrected_by, role, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      entry.document_id,
      entry.field_name,
      entry.old_value,
      entry.new_value,
      entry.reason,
      entry.corrected_by,
      entry.role,
      ts
    );
  return { id, ...entry, created_at: ts };
}

export function listCorrectionHistory(documentId?: string, limit = 100): CorrectionHistoryRecord[] {
  const where = documentId ? 'WHERE c.document_id = ?' : '';
  const params = documentId ? [documentId, limit] : [limit];
  const rows = getDb()
    .prepare(
      `SELECT c.*, d.original_name AS filename
       FROM correction_history c
       JOIN documents d ON d.id = c.document_id
       ${where}
       ORDER BY c.created_at DESC
       LIMIT ?`
    )
    .all(...params) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    document_id: String(r.document_id),
    filename: r.filename ? String(r.filename) : undefined,
    field_name: String(r.field_name),
    old_value: (r.old_value as string | null) ?? null,
    new_value: (r.new_value as string | null) ?? null,
    reason: (r.reason as string | null) ?? null,
    corrected_by: String(r.corrected_by),
    role: String(r.role) as UserRole,
    created_at: String(r.created_at),
  }));
}

export function upsertDocumentEmbedding(
  documentId: string,
  model: string,
  vector: number[],
  textPreview: string
): void {
  getDb()
    .prepare(
      `INSERT INTO document_embeddings (document_id, model, dimensions, vector_json, text_preview, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(document_id) DO UPDATE SET
         model = excluded.model,
         dimensions = excluded.dimensions,
         vector_json = excluded.vector_json,
         text_preview = excluded.text_preview,
         updated_at = excluded.updated_at`
    )
    .run(documentId, model, vector.length, JSON.stringify(vector), textPreview.slice(0, 500), nowIso());
}

export function listDocumentEmbeddings(): Array<{
  document_id: string;
  model: string;
  vector: number[];
  text_preview: string;
}> {
  const rows = getDb()
    .prepare('SELECT document_id, model, vector_json, text_preview FROM document_embeddings')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    document_id: String(r.document_id),
    model: String(r.model),
    vector: safeParseJson<number[]>(r.vector_json as string, []),
    text_preview: String(r.text_preview ?? ''),
  }));
}

export function insertCrossVerification(
  record: Omit<CrossVerificationRecord, 'id' | 'created_at'>
): CrossVerificationRecord {
  const id = crypto.randomUUID();
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO cross_verifications (
        id, mode, left_document_id, left_filename, right_document_id, right_filename,
        third_document_id, third_filename, summary_status, match_count, mismatch_count, missing_count,
        field_comparisons_json, record_matches_json, three_way_summary_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      record.mode,
      record.left_document_id,
      record.left_filename,
      record.right_document_id,
      record.right_filename,
      record.third_document_id ?? null,
      record.third_filename ?? null,
      record.summary_status,
      record.match_count,
      record.mismatch_count,
      record.missing_count,
      JSON.stringify(record.field_comparisons),
      JSON.stringify(record.record_matches),
      record.three_way_summary ? JSON.stringify(record.three_way_summary) : null,
      record.created_by,
      ts
    );
  return { id, ...record, created_at: ts };
}

export function listCrossVerifications(limit = 30): CrossVerificationRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM cross_verifications ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    mode: String(r.mode) as CrossVerificationRecord['mode'],
    left_document_id: String(r.left_document_id),
    left_filename: String(r.left_filename),
    right_document_id: String(r.right_document_id),
    right_filename: String(r.right_filename),
    third_document_id: (r.third_document_id as string | null) ?? null,
    third_filename: (r.third_filename as string | null) ?? null,
    summary_status: String(r.summary_status) as CrossVerificationRecord['summary_status'],
    match_count: Number(r.match_count),
    mismatch_count: Number(r.mismatch_count),
    missing_count: Number(r.missing_count),
    field_comparisons: safeParseJson(r.field_comparisons_json as string, []),
    record_matches: safeParseJson(r.record_matches_json as string, []),
    three_way_summary: safeParseJson<ThreeWaySummary | null>(r.three_way_summary_json as string, null),
    created_by: String(r.created_by),
    created_at: String(r.created_at),
  }));
}

export function listAuditLogs(limit = 150): AuditLogRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    action: String(r.action),
    entity_type: String(r.entity_type),
    entity_id: (r.entity_id as string | null) ?? null,
    actor: String(r.actor),
    role: String(r.role) as UserRole,
    details: safeParseJson<Record<string, unknown>>(r.details_json as string, {}),
    created_at: String(r.created_at),
  }));
}

export function listAllExistingInvoices(): Array<{
  document_id: string;
  filename: string;
  invoice_number: string | null;
  supplier_name: string | null;
  total: number | null;
  invoice_date: string | null;
}> {
  const rows = getDb()
    .prepare(
      `SELECT d.id AS document_id, d.original_name AS filename,
              e.invoice_number, e.supplier_name, e.total, e.invoice_date
       FROM documents d
       JOIN extraction_results e ON e.document_id = d.id`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    document_id: String(r.document_id),
    filename: String(r.filename),
    invoice_number: (r.invoice_number as string | null) ?? null,
    supplier_name: (r.supplier_name as string | null) ?? null,
    total: r.total !== null && r.total !== undefined ? Number(r.total) : null,
    invoice_date: (r.invoice_date as string | null) ?? null,
  }));
}

export function getDashboardSummary(): DashboardSummary {
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
         COUNT(*) AS total_documents,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
         SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END) AS needs_review_count,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_count,
         SUM(CASE WHEN status IN ('queued', 'processing', 'uploaded') THEN 1 ELSE 0 END) AS active_count,
         COALESCE(SUM(page_count), 0) AS total_pages,
         AVG(CASE WHEN processing_time_ms IS NOT NULL THEN processing_time_ms END) AS avg_ms
       FROM documents`
    )
    .get() as Record<string, number | null>;

  const currencyRows = db
    .prepare(
      `SELECT UPPER(TRIM(COALESCE(NULLIF(currency, ''), 'UNSPECIFIED'))) AS curr,
              COALESCE(SUM(total), 0) AS total_val,
              COUNT(*) AS cnt
       FROM extraction_results
       WHERE total IS NOT NULL
       GROUP BY curr`
    )
    .all() as Array<{ curr: string; total_val: number; cnt: number }>;

  const totalsMap = new Map<string, { total: number; count: number }>();
  for (const r of currencyRows) {
    const code = normalizeCurrencyCode(r.curr) ?? 'UNSPECIFIED';
    const prev = totalsMap.get(code) ?? { total: 0, count: 0 };
    totalsMap.set(code, {
      total: Math.round((prev.total + Number(r.total_val ?? 0)) * 100) / 100,
      count: prev.count + Number(r.cnt ?? 0),
    });
  }

  const currencyTotals = Array.from(totalsMap.entries())
    .map(([currency, stats]) => ({
      currency,
      total: stats.total,
      count: stats.count,
    }))
    .sort((a, b) => b.count - a.count || b.total - a.total);

  const primaryCurrency =
    currencyTotals.find((c) => c.currency !== 'UNSPECIFIED')?.currency ??
    currencyTotals[0]?.currency ??
    'USD';
  const primaryTotal =
    currencyTotals.find((c) => c.currency === primaryCurrency)?.total ?? 0;

  const issueCounts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN severity = 'error' AND resolved = 0 THEN 1 ELSE 0 END) AS errs,
         SUM(CASE WHEN severity = 'warning' AND resolved = 0 THEN 1 ELSE 0 END) AS warns
       FROM validation_issues`
    )
    .get() as Record<string, number | null>;

  const corrCount = db.prepare('SELECT COUNT(*) AS c FROM correction_history').get() as { c: number };
  const verCount = db.prepare('SELECT COUNT(*) AS c FROM cross_verifications').get() as { c: number };
  const embCount = db.prepare('SELECT COUNT(*) AS c FROM document_embeddings').get() as { c: number };

  const statusBreakdown = db
    .prepare(`SELECT status, COUNT(*) AS count FROM documents GROUP BY status ORDER BY count DESC`)
    .all() as Array<{ status: string; count: number }>;

  const typeBreakdown = db
    .prepare(`SELECT file_type, COUNT(*) AS count FROM documents GROUP BY file_type ORDER BY count DESC`)
    .all() as Array<{ file_type: string; count: number }>;

  const recentDocs = listDocuments({ limit: 8, sortBy: 'created_at', sortDir: 'desc' }).items;
  const recentIssues = listValidationIssues({ resolved: 'open', limit: 6 });
  const allDocsForAging = listDocuments({ limit: 200 }).items;
  const apSummary = computeApAgingAndSpend(allDocsForAging, new Date());

  return {
    total_documents: Number(counts.total_documents ?? 0),
    completed_count: Number(counts.completed_count ?? 0),
    needs_review_count: Number(counts.needs_review_count ?? 0),
    failed_count: Number(counts.failed_count ?? 0),
    queued_or_processing_count: Number(counts.active_count ?? 0),
    total_extracted_value: primaryTotal,
    primary_currency: primaryCurrency,
    currency_totals: currencyTotals,
    total_pages_processed: Number(counts.total_pages ?? 0),
    open_validation_errors: Number(issueCounts.errs ?? 0),
    open_validation_warnings: Number(issueCounts.warns ?? 0),
    total_corrections: Number(corrCount.c ?? 0),
    total_verifications: Number(verCount.c ?? 0),
    embedded_document_count: Number(embCount.c ?? 0),
    avg_processing_ms: counts.avg_ms !== null && counts.avg_ms !== undefined ? Math.round(Number(counts.avg_ms)) : null,
    status_breakdown: statusBreakdown.map((r) => ({ status: String(r.status), count: Number(r.count) })),
    type_breakdown: typeBreakdown.map((r) => ({ file_type: String(r.file_type), count: Number(r.count) })),
    recent_documents: recentDocs,
    recent_issues: recentIssues,
    ap_summary: apSummary,
  };
}

// ---------------- Approval Workflow Persistence ----------------

export function addApprovalHistory(entry: {
  document_id: string;
  from_status: ApprovalStatus;
  to_status: ApprovalStatus;
  action: ApprovalAction;
  actor: string;
  role: UserRole;
  comment: string | null;
}): ApprovalHistoryRecord {
  const id = crypto.randomUUID();
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO approval_history (
        id, document_id, from_status, to_status, action, actor, role, comment, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      entry.document_id,
      entry.from_status,
      entry.to_status,
      entry.action,
      entry.actor,
      entry.role,
      entry.comment,
      ts
    );
  return { id, ...entry, created_at: ts };
}

export function listApprovalHistory(documentId?: string, limit = 100): ApprovalHistoryRecord[] {
  const where = documentId ? 'WHERE a.document_id = ?' : '';
  const params = documentId ? [documentId, limit] : [limit];
  const rows = getDb()
    .prepare(
      `SELECT a.*, d.original_name AS filename
       FROM approval_history a
       JOIN documents d ON d.id = a.document_id
       ${where}
       ORDER BY a.created_at DESC
       LIMIT ?`
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    document_id: String(r.document_id),
    filename: r.filename ? String(r.filename) : undefined,
    from_status: String(r.from_status) as ApprovalStatus,
    to_status: String(r.to_status) as ApprovalStatus,
    action: String(r.action) as ApprovalAction,
    actor: String(r.actor),
    role: String(r.role) as UserRole,
    comment: (r.comment as string | null) ?? null,
    created_at: String(r.created_at),
  }));
}

export function transitionDocumentApproval(input: {
  documentId: string;
  action: 'submit' | 'approve' | 'reject' | 'request_changes';
  actor: string;
  role: UserRole;
  comment?: string | null;
}): { document: DocumentRecord; history: ApprovalHistoryRecord } {
  const doc = getDocumentById(input.documentId);
  if (!doc) {
    throw new Error('Document not found.');
  }
  if (doc.status === 'failed') {
    throw new Error('Failed or corrupted documents cannot be submitted or approved.');
  }

  const fromStatus = doc.approval_status;
  let toStatus: ApprovalStatus = fromStatus;
  switch (input.action) {
    case 'submit':
      toStatus = 'pending_approval';
      break;
    case 'approve':
      toStatus = 'approved';
      break;
    case 'reject':
      toStatus = 'rejected';
      break;
    case 'request_changes':
      toStatus = 'changes_requested';
      break;
  }

  const ts = nowIso();
  const patch: Parameters<typeof updateDocument>[1] = {
    approval_status: toStatus,
    approval_updated_by: input.actor,
    approval_updated_at: ts,
  };
  if (input.action === 'request_changes') {
    patch.needs_manual_review = true;
    patch.status = 'needs_review';
  }
  updateDocument(doc.id, patch);

  const history = addApprovalHistory({
    document_id: doc.id,
    from_status: fromStatus,
    to_status: toStatus,
    action: input.action,
    actor: input.actor,
    role: input.role,
    comment: input.comment?.trim() || null,
  });

  addAuditLog(`approval.${input.action}`, 'document', doc.id, input.actor, input.role, {
    filename: doc.original_name,
    from_status: fromStatus,
    to_status: toStatus,
    comment: input.comment?.trim() || null,
  });

  return { document: getDocumentById(doc.id)!, history };
}

// ---------------- Accounting Export Logs ----------------

export function insertExportLog(entry: {
  format: AccountingExportFormat;
  filename: string;
  document_ids: string[];
  exported_by: string;
  role: UserRole;
}): ExportLogRecord {
  const id = crypto.randomUUID();
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO export_logs (
        id, format, filename, document_ids_json, document_count, exported_by, role, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      entry.format,
      entry.filename,
      JSON.stringify(entry.document_ids),
      entry.document_ids.length,
      entry.exported_by,
      entry.role,
      ts
    );

  return {
    id,
    format: entry.format,
    filename: entry.filename,
    document_ids: entry.document_ids,
    document_count: entry.document_ids.length,
    exported_by: entry.exported_by,
    role: entry.role,
    created_at: ts,
  };
}

export function listExportLogs(limit = 50): ExportLogRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM export_logs ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    format: String(r.format) as AccountingExportFormat,
    filename: String(r.filename),
    document_ids: safeParseJson<string[]>(r.document_ids_json as string, []),
    document_count: Number(r.document_count ?? 0),
    exported_by: String(r.exported_by),
    role: String(r.role) as UserRole,
    created_at: String(r.created_at),
  }));
}

export function getExportLogById(id: string): ExportLogRecord | null {
  const r = getDb()
    .prepare('SELECT * FROM export_logs WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    id: String(r.id),
    format: String(r.format) as AccountingExportFormat,
    filename: String(r.filename),
    document_ids: safeParseJson<string[]>(r.document_ids_json as string, []),
    document_count: Number(r.document_count ?? 0),
    exported_by: String(r.exported_by),
    role: String(r.role) as UserRole,
    created_at: String(r.created_at),
  };
}

// ---------------- Server-Side IMAP Settings (Secrets never returned in GET) ----------------

const DEFAULT_IMAP_CONFIG: ImapConfigStored = {
  enabled: false,
  host: '',
  port: 993,
  tls: true,
  username: '',
  password: '',
  folder: 'INBOX',
  webhook_secret: '',
  last_test_status: 'untested',
  last_test_message: null,
  last_tested_at: null,
  updated_at: null,
};

export function getImapConfigRaw(): ImapConfigStored {
  const row = getDb()
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get('imap_settings') as { value_json: string } | undefined;
  if (!row) return { ...DEFAULT_IMAP_CONFIG };
  return { ...DEFAULT_IMAP_CONFIG, ...safeParseJson<Partial<ImapConfigStored>>(row.value_json, {}) };
}

export function toPublicImapConfig(cfg: ImapConfigStored): ImapConfigPublic {
  return {
    enabled: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    tls: cfg.tls,
    username: cfg.username,
    password_configured: Boolean(cfg.password && cfg.password.length > 0),
    folder: cfg.folder || 'INBOX',
    webhook_secret_configured: Boolean(cfg.webhook_secret && cfg.webhook_secret.length > 0),
    last_test_status: cfg.last_test_status ?? 'untested',
    last_test_message: cfg.last_test_message ?? null,
    last_tested_at: cfg.last_tested_at ?? null,
    updated_at: cfg.updated_at ?? null,
  };
}

export function saveImapConfig(patch: {
  enabled?: boolean;
  host?: string;
  port?: number;
  tls?: boolean;
  username?: string;
  password?: string;
  clear_password?: boolean;
  folder?: string;
  webhook_secret?: string;
  clear_webhook_secret?: boolean;
}): ImapConfigPublic {
  const current = getImapConfigRaw();
  const ts = nowIso();
  const next: ImapConfigStored = {
    enabled: patch.enabled ?? current.enabled,
    host: patch.host !== undefined ? patch.host.trim() : current.host,
    port: patch.port ?? current.port,
    tls: patch.tls ?? current.tls,
    username: patch.username !== undefined ? patch.username.trim() : current.username,
    password: patch.clear_password
      ? ''
      : patch.password !== undefined && patch.password !== ''
        ? patch.password
        : current.password,
    folder: patch.folder !== undefined ? patch.folder.trim() || 'INBOX' : current.folder,
    webhook_secret: patch.clear_webhook_secret
      ? ''
      : patch.webhook_secret !== undefined && patch.webhook_secret !== ''
        ? patch.webhook_secret
        : current.webhook_secret,
    last_test_status: current.last_test_status,
    last_test_message: current.last_test_message,
    last_tested_at: current.last_tested_at,
    updated_at: ts,
  };
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    )
    .run('imap_settings', JSON.stringify(next), ts);
  return toPublicImapConfig(next);
}

export function updateImapTestResult(status: 'connected' | 'not_connected', message: string, testedAt: string): ImapConfigPublic {
  const current = getImapConfigRaw();
  const next: ImapConfigStored = {
    ...current,
    last_test_status: status,
    last_test_message: message,
    last_tested_at: testedAt,
  };
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    )
    .run('imap_settings', JSON.stringify(next), nowIso());
  return toPublicImapConfig(next);
}
