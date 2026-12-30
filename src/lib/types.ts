import { z } from 'zod';

export type DocumentType = 'pdf' | 'jpg' | 'png' | 'tiff' | 'xlsx' | 'xls' | 'csv' | 'eml' | 'unknown';

export type DocumentCategory =
  | 'invoice'
  | 'purchase_order'
  | 'delivery_note'
  | 'spreadsheet'
  | 'other';

export type ApprovalStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'changes_requested';

export type ApprovalAction = 'submit' | 'approve' | 'reject' | 'request_changes' | 'reopened_by_edit';

export type PaymentStatus = 'unpaid' | 'paid' | 'snoozed';

export type DocumentStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'needs_review'
  | 'failed';

export type ValidationSeverity = 'error' | 'warning' | 'info';

export type ValidationCategory =
  | 'missing_field'
  | 'invalid_numeric'
  | 'duplicate_invoice'
  | 'subtotal_mismatch'
  | 'total_mismatch'
  | 'line_item_mismatch'
  | 'currency_mismatch'
  | 'date_invalid'
  | 'low_confidence'
  | 'poor_image_quality';

export type UserRole = 'admin' | 'analyst' | 'viewer';

export type NavPage =
  | 'dashboard'
  | 'upload'
  | 'documents'
  | 'queue'
  | 'extraction'
  | 'validation'
  | 'cross-verify'
  | 'search'
  | 'history'
  | 'settings';

export const LineItemSchema = z.object({
  description: z.string().nullable().default(null),
  quantity: z.number().nullable().default(null),
  unit_price: z.number().nullable().default(null),
  amount: z.number().nullable().default(null),
  currency: z.string().nullable().default(null),
  source_page: z.number().int().positive().nullable().default(null),
  confidence: z.number().min(0).max(1).nullable().default(null),
});

export type LineItem = z.infer<typeof LineItemSchema>;

export const BoundingBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

export type BoundingBox = z.infer<typeof BoundingBoxSchema>;

export const FieldEvidenceSchema = z.object({
  field: z.string(),
  snippet: z.string().nullable().default(null),
  page: z.number().int().positive().nullable().default(null),
  confidence: z.number().min(0).max(1).nullable().default(null),
  bbox: BoundingBoxSchema.nullable().optional(),
});

export type FieldEvidence = z.infer<typeof FieldEvidenceSchema>;

export const ExtractedInvoiceSchema = z.object({
  invoice_number: z.string().nullable().default(null),
  po_number: z.string().nullable().optional(),
  invoice_date: z.string().nullable().default(null),
  due_date: z.string().nullable().optional(),
  supplier_name: z.string().nullable().default(null),
  customer_name: z.string().nullable().default(null),
  subtotal: z.number().nullable().default(null),
  tax: z.number().nullable().default(null),
  total: z.number().nullable().default(null),
  currency: z.string().nullable().default(null),
  line_items: z.array(LineItemSchema).default([]),
  field_evidence: z.array(FieldEvidenceSchema).default([]),
  overall_confidence: z.number().min(0).max(1).nullable().default(null),
});

export type ExtractedInvoice = z.infer<typeof ExtractedInvoiceSchema>;

export interface SpreadsheetRecord {
  sheet_name: string;
  row_index: number;
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  raw_row: Record<string, unknown>;
}

export interface DocumentRecord {
  id: string;
  filename: string;
  original_name: string;
  file_type: DocumentType;
  mime_type: string;
  file_size: number;
  sha256: string;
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
  uploaded_by: string;
  doc_category: DocumentCategory;
  approval_status: ApprovalStatus;
  approval_updated_by: string | null;
  approval_updated_at: string | null;
  payment_status: PaymentStatus;
  paid_at: string | null;
  snoozed_until: string | null;
  source_email_metadata: {
    subject?: string | null;
    from?: string | null;
    date?: string | null;
    message_id?: string | null;
    source_type?: 'eml_upload' | 'imap' | 'webhook';
  } | null;
  created_at: string;
  updated_at: string;
  // Joined summary fields when returned from list endpoints
  invoice_number?: string | null;
  po_number?: string | null;
  supplier_name?: string | null;
  customer_name?: string | null;
  invoice_date?: string | null;
  due_date?: string | null;
  subtotal?: number | null;
  tax?: number | null;
  total?: number | null;
  currency?: string | null;
  overall_confidence?: number | null;
  validation_error_count?: number;
  validation_warning_count?: number;
  has_embedding?: boolean;
}

export interface DocumentPageRecord {
  id: string;
  document_id: string;
  page_number: number;
  sheet_name: string | null;
  extraction_source: 'native_pdf' | 'ocr_gemini' | 'spreadsheet' | 'csv' | 'none';
  raw_text: string;
  char_count: number;
  is_scanned: boolean;
  confidence?: number | null;
  ocr_engine?: string | null;
  processing_time_ms: number | null;
}

export interface ExtractionRecord {
  id: string;
  document_id: string;
  invoice_number: string | null;
  po_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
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
  created_at: string;
  updated_at: string;
}

export interface ApprovalHistoryRecord {
  id: string;
  document_id: string;
  filename?: string;
  from_status: ApprovalStatus;
  to_status: ApprovalStatus;
  action: ApprovalAction;
  actor: string;
  role: UserRole;
  comment: string | null;
  created_at: string;
}

export type AccountingExportFormat =
  | 'tally_xml'
  | 'quickbooks_csv'
  | 'journal_csv'
  | 'journal_xlsx';

export interface ExportLogRecord {
  id: string;
  format: AccountingExportFormat;
  filename: string;
  document_ids: string[];
  document_count: number;
  exported_by: string;
  role: UserRole;
  created_at: string;
}

export interface ImapConfigPublic {
  enabled: boolean;
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password_configured: boolean;
  folder: string;
  webhook_secret_configured: boolean;
  last_test_status: 'untested' | 'connected' | 'not_connected';
  last_test_message: string | null;
  last_tested_at: string | null;
  updated_at: string | null;
}

export interface ValidationIssue {
  id: string;
  document_id: string;
  filename?: string;
  invoice_number?: string | null;
  approval_status?: ApprovalStatus;
  doc_category?: DocumentCategory;
  category: ValidationCategory;
  severity: ValidationSeverity;
  field: string;
  message: string;
  expected_value: string | null;
  actual_value: string | null;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface ProcessingJobRecord {
  id: string;
  document_id: string;
  filename?: string;
  file_type?: DocumentType;
  error_code?: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed';
  stage: string;
  progress: number;
  attempts: number;
  max_attempts: number;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface CorrectionHistoryRecord {
  id: string;
  document_id: string;
  filename?: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  corrected_by: string;
  role: UserRole;
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  actor: string;
  role: UserRole;
  details: Record<string, unknown>;
  created_at: string;
}

export interface FieldComparisonRow {
  field: string;
  label: string;
  left_value: string | number | null;
  right_value: string | number | null;
  status: 'match' | 'mismatch' | 'missing_left' | 'missing_right' | 'both_missing';
  delta: number | null;
  notes: string;
  left_evidence?: string | null;
  right_evidence?: string | null;
}

export interface ThreeWayFieldRow {
  field: string;
  label: string;
  po_value: string | number | null;
  grn_value: string | number | null;
  invoice_value: string | number | null;
  status: 'match' | 'mismatch' | 'missing';
  delta: number | null;
  notes: string;
}

export interface ThreeWayLineItemRow {
  description: string;
  po_qty: number | null;
  grn_qty: number | null;
  invoice_qty: number | null;
  po_unit_price: number | null;
  invoice_unit_price: number | null;
  po_amount: number | null;
  invoice_amount: number | null;
  status: 'match' | 'qty_mismatch' | 'price_mismatch' | 'missing';
  notes: string;
}

export interface ThreeWaySummary {
  po_document_id: string;
  po_filename: string;
  grn_document_id: string;
  grn_filename: string;
  invoice_document_id: string;
  invoice_filename: string;
  tolerance_used: number;
  field_rows: ThreeWayFieldRow[];
  line_item_rows: ThreeWayLineItemRow[];
}

export interface CrossVerificationRecord {
  id: string;
  mode: 'pdf_vs_pdf' | 'pdf_vs_spreadsheet' | 'three_way_match';
  left_document_id: string;
  left_filename: string;
  right_document_id: string;
  right_filename: string;
  third_document_id?: string | null;
  third_filename?: string | null;
  summary_status: 'matched' | 'discrepancies' | 'missing_records';
  match_count: number;
  mismatch_count: number;
  missing_count: number;
  field_comparisons: FieldComparisonRow[];
  record_matches: Array<{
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
  }>;
  three_way_summary?: ThreeWaySummary | null;
  created_by: string;
  created_at: string;
}

export interface SearchResultItem {
  document_id: string;
  filename: string;
  file_type: DocumentType;
  status: DocumentStatus;
  invoice_number: string | null;
  supplier_name: string | null;
  total: number | null;
  currency: string | null;
  invoice_date: string | null;
  score: number;
  keyword_score: number;
  semantic_score: number;
  match_type: 'keyword' | 'semantic' | 'hybrid';
  matched_page: number | null;
  snippet: string;
}

export interface SystemSettings {
  max_file_size_mb: number;
  pdf_chunk_pages: number;
  worker_concurrency: number;
  max_retries: number;
  confidence_threshold: number;
  numeric_tolerance: number;
  ocr_preprocess_enabled: boolean;
  auto_embed_on_extract: boolean;
}

export type AgingBucketKey = 'current' | 'days_1_30' | 'days_31_60' | 'days_60_plus' | 'no_due_date';

export interface SupplierSpendEntry {
  supplier_name: string;
  invoice_count: number;
  total_spend: number;
  unpaid_spend: number;
  currency: string;
  document_ids: string[];
}

export interface CurrencyTotalEntry {
  currency: string;
  total: number;
  count: number;
}

export interface AgingBucketSummary {
  bucket: AgingBucketKey;
  label: string;
  count: number;
  total_amount: number;
  amounts_by_currency?: CurrencyTotalEntry[];
}

export interface DueDateReminderItem {
  document_id: string;
  filename: string;
  invoice_number: string | null;
  supplier_name: string | null;
  due_date: string;
  total: number | null;
  currency: string | null;
  payment_status: PaymentStatus;
  snoozed_until: string | null;
  is_snoozed: boolean;
  days_overdue: number;
  bucket: AgingBucketKey;
}

export interface ApAgingAndSpendSummary {
  reference_date: string;
  primary_currency?: string;
  supplier_spend: SupplierSpendEntry[];
  aging_buckets: AgingBucketSummary[];
  due_reminders: DueDateReminderItem[];
  total_unpaid: number;
  total_overdue: number;
  unpaid_by_currency?: CurrencyTotalEntry[];
  overdue_by_currency?: CurrencyTotalEntry[];
}

export interface DashboardSummary {
  total_documents: number;
  completed_count: number;
  needs_review_count: number;
  failed_count: number;
  queued_or_processing_count: number;
  total_extracted_value: number;
  primary_currency: string;
  currency_totals?: CurrencyTotalEntry[];
  total_pages_processed: number;
  open_validation_errors: number;
  open_validation_warnings: number;
  total_corrections: number;
  total_verifications: number;
  embedded_document_count: number;
  avg_processing_ms: number | null;
  status_breakdown: Array<{ status: string; count: number }>;
  type_breakdown: Array<{ file_type: string; count: number }>;
  recent_documents: DocumentRecord[];
  recent_issues: ValidationIssue[];
  ap_summary?: ApAgingAndSpendSummary;
}

export interface EvaluationReport {
  generated_at: string;
  environment: {
    node_version: string;
    platform: string;
    gemini_configured: boolean;
    gemini_model: string;
    embedding_model: string;
  };
  summary: {
    total_fixtures: number;
    passed_fixtures: number;
    success_rate_pct: number;
    failure_rate_pct: number;
    field_extraction_accuracy_pct: number | null;
    avg_processing_ms: number;
    large_pdf_pages: number;
    large_pdf_time_ms: number;
    large_pdf_pages_per_sec: number;
    large_pdf_peak_rss_mb: number;
  };
  format_results: Array<{
    fixture: string;
    format: string;
    expected_outcome: 'success' | 'rejected';
    actual_outcome: 'success' | 'rejected' | 'error';
    processing_ms: number;
    pages_or_sheets: number;
    chars_extracted: number;
    notes: string;
  }>;
  extraction_accuracy: Array<{
    fixture: string;
    field: string;
    expected: string;
    actual: string | null;
    exact_match: boolean;
    method: string;
  }>;
  validation_tests: Array<{
    case_name: string;
    passed: boolean;
    expected_category: string;
    actual_categories: string[];
  }>;
  ocr_accuracy?: Array<{
    fixture: string;
    format: string;
    engine: string;
    ocr_chars: number;
    keyword_recall_pct: number;
    field_exact_match_pct: number | null;
    matched_keywords: string[];
    missed_keywords: string[];
    processing_ms: number;
    notes: string;
  }>;
  queue_recovery_verified?: boolean;
}
