# REST API Reference

Base path: `/api`

| Method | Endpoint | Auth (`AUTH_REQUIRED=true`) | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Open | Runtime capability status, `ocr_renderer`, Ghostscript version, queue depth, model IDs |
| `GET` | `/api/auth/session` | Open | Current actor/role and auth enforcement status |
| `POST` | `/api/auth/login` | Open | Exchange configured `ADMIN_PASSCODE` for signed 12h HMAC-SHA256 bearer token |
| `GET` | `/api/dashboard` | `admin`, `analyst`, `viewer` | Live KPI aggregates, multi-currency totals, breakdowns, recent docs, open issues, and `ap_summary` |
| `GET` | `/api/documents` | `admin`, `analyst`, `viewer` | Paginated, sortable, filterable document list (`status`, `file_type`, `approval_status`, `doc_category`, `search`) |
| `POST` | `/api/documents/upload` | `admin`, `analyst` | Batch multipart upload (`files`, max **25 files**, default **500 MB/file**, configurable `1–500 MB`; `.eml` files auto-unpack supported attachments) |
| `GET` | `/api/documents/:id` | `admin`, `analyst`, `viewer` | Document metadata, extraction JSON (with `po_number`, `due_date`, `field_evidence` w/ real `bbox` if available), validation issues, corrections, approval history, jobs |
| `GET` | `/api/documents/:id/pages` | `admin`, `analyst`, `viewer` | Paginated raw extracted/OCR text per page or worksheet (includes `confidence`, `ocr_engine`) |
| `GET` | `/api/documents/:id/preview` | `admin`, `analyst`, `viewer` | Render page raster PNG (`?page=N`) for PDF (Ghostscript) and raster images (Sharp) for the Field Evidence Inspector |
| `GET` | `/api/documents/:id/download` | `admin`, `analyst`, `viewer` | Download original uploaded source file (path-confined) |
| `PATCH` | `/api/documents/:id/category` | `admin`, `analyst` | Tag document category (`invoice`, `purchase_order`, `delivery_note`, `spreadsheet`, `other`) |
| `POST` | `/api/documents/:id/approval` | `admin`, `analyst` | Transition approval state (`submit`, `approve`, `reject`, `request_changes`) and log immutable `approval_history` |
| `PATCH` | `/api/documents/:id/payment` | `admin`, `analyst` | Update AP payment status (`mark_paid`, `mark_unpaid`, `snooze`) and return refreshed `ap_summary` |
| `DELETE` | `/api/documents/:id` | `admin`, `analyst` | Remove document record, cascaded rows, and stored source file |
| `PATCH` | `/api/documents/:id/extraction` | `admin`, `analyst` | Save manual corrections (including `po_number`, `due_date`), log history, re-validate. Returns `409 APPROVAL_LOCKED` on `approved` docs unless `reopen_approved: true` + `reason` (`>= 3` chars) |
| `POST` | `/api/documents/:id/reprocess` | `admin`, `analyst` | Re-enqueue a failed or existing document (`422` for non-retryable corrupt/encrypted files) |
| `POST` | `/api/documents/:id/embed` | `admin`, `analyst` | Generate and store `gemini-embedding-2` vector for a document |
| `GET` | `/api/jobs` | `admin`, `analyst`, `viewer` | List background processing jobs and queue counts |
| `GET` | `/api/validation/issues` | `admin`, `analyst`, `viewer` | Filter validation issues by `severity`, `category`, `approval_status`, `resolved` |
| `POST` | `/api/validation/issues/:id/resolve` | `admin`, `analyst` | Mark a validation issue resolved or reopened |
| `GET` | `/api/cross-verify` | `admin`, `analyst`, `viewer` | List saved cross-verification reports (`pdf_vs_pdf`, `pdf_vs_spreadsheet`, `three_way_match`) |
| `POST` | `/api/cross-verify/pdf-vs-pdf` | `admin`, `analyst` | Run deterministic PDF-vs-PDF comparison |
| `POST` | `/api/cross-verify/pdf-vs-spreadsheet` | `admin`, `analyst` | Reconcile extracted PDFs/images against an Excel/CSV ledger |
| `POST` | `/api/cross-verify/three-way` | `admin`, `analyst` | Run deterministic 3-Way Match (`po_document_id`, `delivery_note_document_id`, `invoice_document_id`) within `numeric_tolerance` |
| `POST` | `/api/exports/accounting` | `admin`, `analyst` | Generate & download `tally_xml`, `quickbooks_csv`, `journal_csv`, or `journal_xlsx` and log to `export_logs` |
| `GET` | `/api/exports/history` | `admin`, `analyst`, `viewer` | List saved accounting export logs |
| `GET` | `/api/exports/history/:id/download` | `admin`, `analyst`, `viewer` | Deterministically re-download a logged accounting export |
| `GET` | `/api/email/imap` | `admin`, `analyst`, `viewer` | Fetch public IMAP configuration (`password_configured` / `webhook_secret_configured` booleans only; secrets never returned) |
| `PUT` | `/api/email/imap` | `admin` | Save IMAP settings and write-only credentials (`password`, `webhook_secret`) |
| `POST` | `/api/email/imap/test` | `admin` | Run live TCP/TLS IMAP handshake & auth check returning honest `connected` or `not_connected` |
| `POST` | `/api/email/imap/sync` | `admin`, `analyst` | Fetch `UNSEEN` messages from configured IMAP folder and ingest supported attachments |
| `POST` | `/api/email/inbound` | Webhook secret (`x-webhook-secret` / Bearer if configured) | Ingest raw `message/rfc822` or JSON email payloads with attachments |
| `GET` | `/api/search` | `admin`, `analyst`, `viewer` | Hybrid / keyword / semantic search (`q`, `mode`, `file_type`) |
| `POST` | `/api/search/reindex` | `admin`, `analyst` | Batch generate Gemini embeddings for extracted documents |
| `GET` | `/api/history` | `admin`, `analyst`, `viewer` | Audit logs, manual corrections, approval transitions, accounting export logs, and job history |
| `GET` | `/api/settings` | `admin`, `analyst`, `viewer` | Fetch pipeline settings and runtime capabilities |
| `PATCH` | `/api/settings` | `admin` | Update pipeline settings (`max_file_size_mb` allowed range: `1–500`) |
| `GET` | `/api/evaluation` | `admin`, `analyst`, `viewer` | Return actual measured `data/evaluation-report.json` |

## Upload Size & Batch Limit Behavior

- **Single source of truth**: `settings.max_file_size_mb` (default **`500 MB`**, editable via `PATCH /api/settings` from `1` to `500 MB`).
- **Hard Multer safety ceiling**: **`500 MB`** per file and **`25` files** per request (`HARD_MAX_FILE_SIZE_MB` and `MAX_UPLOAD_FILES_PER_BATCH` in `server/routes.ts`).
- Exceeding `settings.max_file_size_mb` (up to `500 MB`) records the rejected file with `status: "failed"`, `error_code: "FILE_TOO_LARGE"`, and `"File exceeds the maximum allowed size of <N> MB."` in the `201` batch response.
- Exceeding the `500 MB` hard ceiling returns JSON **`413`** (`code: "FILE_TOO_LARGE"`). Exceeding `25` files returns JSON **`400`** (`code: "TOO_MANY_FILES"`).
- Uploads stream to disk via Multer `diskStorage` (not buffered whole in memory); SHA-256 inspection reads 64 KB chunks, and scanned OCR runs in 15-page background batches, so a 500 MB / 1000-page PDF stays memory-bounded.

See [`AUTH.md`](AUTH.md) for full details on bearer tokens, partial env var behavior, and authentication enforcement.
