# System Architecture

```text
+------------------------------------------------------------------------+
|                        React 19 + TypeScript SPA                       |
|  Dashboard (Spend & Aging) | Upload (.eml & Batch) | Documents (Exports) |
|  Queue | Extraction (Evidence & Approval) | Validation | Cross-Verify   |
|  Search (Keyword/Semantic/Hybrid) | History | Settings (IMAP/Webhook)  |
+----------------------------------+-------------------------------------+
                                   | REST / JSON + Multipart FormData + Binary Downloads
                                   v
+------------------------------------------------------------------------+
|                    Express API Server (server.ts)                      |
|  - Auth/RBAC middleware (server/auth.ts)                               |
|  - Magic-byte, MIME & corruption scanner (server/fileSecurity.ts)      |
|  - IMAP TCP/TLS client (server/imapClient.ts) + RFC-2822 webhook       |
|  - SQLite-backed async queue w/ startup recovery (server/queue.ts)     |
+-----------+------------------------------+-----------------------------+
            |                              |
            v                              v
+-------------------------+    +-----------------------------------------+
| Document Parsers        |    | AI & Search Layer (server/gemini.ts)    |
| (server/parsers.ts)     |    |  - Interactions API                     |
|  - PDF chunked (pdfjs)  |    |    (gemini-3.5-flash-lite default)      |
|    + line bbox geometry |    |  - Strict JSON Schema (po_number,       |
|  - Encrypted/empty PDF  |    |    due_date, nullable fields)           |
|    detection            |    |  - Vision OCR (image + PDF fallback)    |
|  - Ghostscript raster   |    |  - Embeddings (gemini-embedding-2)      |
|    + pdf-lib fallback   |    |  - 60s timeouts + backoff retries       |
|  - Image QA + upscale   |    +-----------------------------------------+
|    (sharp, TIFF->PNG)   |
|  - Excel (xlsx / biff8) |
|  - CSV (csv-parse)      |
|  - Email (.eml MIME)    |
+-----------+-------------+
            |
            v
+------------------------------------------------------------------------+
| Deterministic Engines (src/lib/) — Unit-Tested via node:test           |
|  - validation.ts: math, missing fields, duplicates, currency, dates    |
|  - crossVerify.ts: PDF-vs-PDF, PDF-vs-Excel/CSV & 3-Way Match          |
|  - accountingExports.ts: Tally XML, QuickBooks CSV, Journal CSV/XLSX   |
|  - aging.ts: AP aging buckets & supplier spend aggregation             |
|  - emailParser.ts: pure TS RFC-2822 / MIME .eml attachment parser      |
+----------------------------------+-------------------------------------+
                                   | Parameterized SQL (WAL, Foreign Keys)
                                   v
+------------------------------------------------------------------------+
|                 SQLite Repository (data/docintel.db)                   |
|  documents | document_pages | extraction_results | validation_issues   |
|  processing_jobs | correction_history | approval_history | export_logs |
|  document_embeddings | cross_verifications | audit_logs | app_settings |
+------------------------------------------------------------------------+
```

## Field Evidence & Honest Coordinate Bounding Boxes

1. During native digital PDF extraction (`parsePdfChunked`), `pdfjs-dist` item transforms are grouped by page line and normalized into fractional coordinates (`{ x, y, width, height }` in `[0..1]`).
2. After structured extraction merges, `attachRealPdfEvidenceBboxes()` matches each `field_evidence` entry to real text lines on the target page and populates `bbox` only when an authentic coordinate match exists.
3. In **Extraction Results**, `/api/documents/:id/preview?page=N` renders the page PNG (via Ghostscript for PDF or Sharp for images), overlaying an SVG `viewBox="0 0 1000 1000"` box **only when `ev.bbox` is non-null**. When `bbox` is absent (OCR scans, spreadsheets, legacy fixtures), the UI explicitly states coordinates are unavailable and displays verified page + snippet evidence without fabricating boxes.

## Approval Workflow & Immutability

- Documents carry `approval_status` (`draft`, `pending_approval`, `approved`, `changes_requested`, `rejected`) and transition via `POST /api/documents/:id/approval`, recording every transition in `approval_history`.
- Once `approved`, `PATCH /api/documents/:id/extraction` rejects silent overwrites with HTTP `409` (`APPROVAL_LOCKED`) unless `reopen_approved: true` is provided alongside an audit reason (`>= 3` characters), which transitions the record to `changes_requested` and logs `reopened_by_edit`.

## Email Ingestion Architecture

- `.eml` uploads, IMAP inbox polling (`server/imapClient.ts`), and `POST /api/email/inbound` share a single MIME parser (`src/lib/emailParser.ts`) and unpack supported invoice attachments (`PDF`, `JPG`, `PNG`, `TIFF`, `XLSX`, `XLS`, `CSV`) into the document pipeline with `source_email_metadata` attached.
- Direct IMAP connects via Node `net`/`tls` sockets and tests reachability/login honestly (`connected` vs `not_connected`). Passwords and webhook secrets are stored strictly write-only in `app_settings` and never echoed in GET responses.

## Known Limitations & Production Path

- **1000 Scanned Pages/Job, Batched**: `MAX_SCANNED_OCR_PAGES_PER_JOB = 1000`, `SCANNED_OCR_BATCH_SIZE = 15` (`server/pipeline.ts`); sequential batches, per-batch persistence/progress.
- **Encrypted PDFs**: Detected via `PasswordException` and rejected with `ENCRYPTED_PDF` (`422` on reprocess).
- **Gemini API Dependency**: Scanned OCR, structured extraction, and semantic embeddings require server-side `GEMINI_API_KEY`.
- **Single-Node SQLite vs. Production Scale**: Reference PostgreSQL + `pgvector` DDL is documented in `docs/DATABASE_SCHEMA.sql`.
- **Benign Runtime/Editor Logs**:
  - `ExperimentalWarning: SQLite is an experimental feature and might change at any time` (Node v22.24.0 stderr warning from `node:sqlite`).
  - `[INFO] Download the React DevTools for a better development experience` (standard React dev build console info log).
  - Vite HMR WebSocket notices inside AI Studio's preview iframe when `DISABLE_HMR=true`.
