-- InvoiceLens AI Relational Schema (SQLite runtime DDL + PostgreSQL/pgvector migration reference)

-- 1. Core documents metadata
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  original_name TEXT NOT NULL,
  file_type TEXT NOT NULL,            -- pdf | jpg | png | tiff | xlsx | xls | csv | unknown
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
  doc_category TEXT NOT NULL DEFAULT 'invoice',             -- invoice | purchase_order | delivery_note | spreadsheet | other
  approval_status TEXT NOT NULL DEFAULT 'draft',            -- draft | pending_approval | approved | rejected | changes_requested
  approval_updated_by TEXT,
  approval_updated_at TEXT,
  payment_status TEXT NOT NULL DEFAULT 'unpaid',            -- unpaid | paid | snoozed
  paid_at TEXT,
  snoozed_until TEXT,
  source_email_metadata_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. Incremental per-page or per-sheet extracted / OCR text
CREATE TABLE IF NOT EXISTS document_pages (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL,
  sheet_name TEXT,
  extraction_source TEXT NOT NULL,    -- native_pdf | ocr_gemini | spreadsheet | csv | none
  raw_text TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  is_scanned INTEGER NOT NULL DEFAULT 0,
  confidence REAL,
  ocr_engine TEXT,
  processing_time_ms INTEGER
);

-- 3. Structured AI / spreadsheet extraction results
CREATE TABLE IF NOT EXISTS extraction_results (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
  invoice_number TEXT,
  po_number TEXT,
  invoice_date TEXT,
  due_date TEXT,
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
  updated_at TEXT NOT NULL
);

-- 4. Validation errors & warnings
CREATE TABLE IF NOT EXISTS validation_issues (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  field TEXT NOT NULL,
  message TEXT NOT NULL,
  expected_value TEXT,
  actual_value TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);

-- 5. Background processing jobs
CREATE TABLE IF NOT EXISTS processing_jobs (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued',
  stage TEXT NOT NULL DEFAULT 'Queued for processing',
  progress INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  error_message TEXT,
  started_at TEXT,
  completed_at TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);

-- 6. Field-level manual correction history
CREATE TABLE IF NOT EXISTS correction_history (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  field_name TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  reason TEXT,
  corrected_by TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 7. Semantic search vector embeddings
-- PostgreSQL + pgvector equivalent:
-- CREATE EXTENSION IF NOT EXISTS vector;
-- vector VECTOR(768) with HNSW index: USING hnsw (vector vector_cosine_ops);
CREATE TABLE IF NOT EXISTS document_embeddings (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector_json TEXT NOT NULL,
  text_preview TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 8. Saved cross-document verification reports (includes 3-Way Match)
CREATE TABLE IF NOT EXISTS cross_verifications (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  left_document_id TEXT NOT NULL,
  left_filename TEXT NOT NULL,
  right_document_id TEXT NOT NULL,
  right_filename TEXT NOT NULL,
  third_document_id TEXT,
  third_filename TEXT,
  summary_status TEXT NOT NULL,
  match_count INTEGER NOT NULL DEFAULT 0,
  mismatch_count INTEGER NOT NULL DEFAULT 0,
  missing_count INTEGER NOT NULL DEFAULT 0,
  field_comparisons_json TEXT NOT NULL DEFAULT '[]',
  record_matches_json TEXT NOT NULL DEFAULT '[]',
  three_way_summary_json TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 9. Approval workflow audit trail
CREATE TABLE IF NOT EXISTS approval_history (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  role TEXT NOT NULL,
  comment TEXT,
  created_at TEXT NOT NULL
);

-- 10. Accounting export logs (Tally XML, QuickBooks CSV, Journal CSV/XLSX)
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

-- 11. Security & processing audit log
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

-- 12. Runtime settings (pipeline config + write-only IMAP/webhook config)
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
