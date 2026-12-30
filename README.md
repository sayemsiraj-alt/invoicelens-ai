# InvoiceLens AI — AI-Powered Document Intelligence System

Enterprise document ingestion, AI structured invoice extraction with source evidence & coordinate bounding boxes, deterministic financial validation, 3-way reconciliation (PO + GRN + Invoice), approval sign-off workflow, accounting exports, email ingestion, AP aging/spend analytics, and hybrid keyword/semantic search.

## Key Capabilities

- **Multi-Format Ingestion**: Supports `PDF` (digital, scanned/image-only, and mixed), `JPG`, `PNG`, `TIFF`, `XLSX`, `XLS` (BIFF8 OLE2 & XML), `CSV`, and `.eml` RFC-2822 emails (automatically unpacking supported invoice attachments) with extension + MIME + magic-byte inspection, encrypted/empty/corrupted file detection, and batch uploads (default **100 MB per file**, configurable `1–150 MB` in System Settings, up to **25 files per batch**).
- **Scanned & Mixed PDF OCR**: Automatically detects image-only PDF pages, rasterizes them with Ghostscript (`-dSAFER`, strict argument arrays; pure-JS `pdf-lib` single-page fallback if unavailable), scores/upscales/sharpens scans with `sharp`, and runs Gemini Vision OCR page-by-page (up to **1000 scanned pages/job**, processed sequentially in **15-page batches** in the background queue; large jobs take longer and consume more Gemini quota) with per-page confidence, `ocr_engine`, verbatim OCR text, and page-numbered evidence.
- **Large Document Processing (1,000+ pages)**: Memory-bounded, page-by-page PDF extraction using `pdfjs-dist` with explicit `page.cleanup()`. Filters financial candidate pages and chunks requests in page order before calling Gemini — never sends an entire 1,000-page document in one prompt.
- **Interactive Field Evidence View**: Clicking any extracted field in **Extraction Results** opens the source page # & verbatim snippet (with value highlighted), confidence score, page preview raster (`/api/documents/:id/preview?page=N`), and an SVG bounding-box overlay **only when real `pdfjs-dist` coordinates exist** (`bbox` is never fabricated for OCR or spreadsheet rows).
- **Approval Workflow & Edit Lock**: Supports `draft` → `pending_approval` → `approved` / `changes_requested` / `rejected` transitions with actor, role, comment, and full audit log. Approved documents are protected against silent edits (`409 APPROVAL_LOCKED`) unless explicitly reopened with an audit reason (`reopen_approved: true`).
- **Deterministic Financial Validation**: Pure TypeScript engine verifying required fields, finite numeric values, line-item math (`qty × unit_price = amount`), subtotal (`sum(line_items) = subtotal`), grand total (`subtotal + tax = total`), duplicate invoices, currency consistency, date sanity, confidence thresholds, and scan quality.
- **Cross-Document Verification & 3-Way Match**: Deterministic `PDF vs PDF`, `PDF vs Excel/CSV`, and `3-Way Match (PO + Delivery Note/GRN + Invoice)` comparisons within configured numeric tolerance, with field & line-item discrepancy tables and CSV export.
- **Accounting Exports & Export History**: Generates downloadable **Tally XML** vouchers, **QuickBooks CSV** bills, and balanced **Double-Entry Journal CSV / XLSX** workbooks logged in `export_logs` with one-click historical re-download.
- **Email Ingestion (`.eml`, IMAP & Inbound Webhook)**: Upload `.eml` files directly, configure IMAP credentials in System Settings (strictly write-only password/webhook secret, real TCP/TLS `Test Connection` returning `connected` or `not_connected`, and `Poll Inbox Now`), or push RFC-2822 / JSON payloads to `POST /api/email/inbound`.
- **Dashboard Supplier Spend & AP Aging**: Extracts `po_number` and `due_date`, aggregates vendor spend (excluding POs & delivery notes), computes AP aging buckets (`Current`, `1–30d`, `31–60d`, `60+d`), and provides actionable Due-Date Reminders (`Mark Paid`, `Snooze +7d`).
- **Hybrid Search**: Parameterized SQL keyword search combined with real Gemini embeddings (`gemini-embedding-2`) and cosine similarity ranking.

## Architecture Decision Record

The assignment brief suggested Python/FastAPI/PostgreSQL/Celery/Redis as a preferred stack and allowed alternatives where more reliable. Because this workspace executes natively as a unified full-stack Node.js 22 runtime on port `3000`:

| Preferred Layer | Implemented Layer | Rationale |
| --- | --- | --- |
| FastAPI (Python) | Express + TypeScript (`server.ts`) | Shared TypeScript domain schemas (`src/lib/types.ts`) across API, pure validation/reconciliation/export engines, and React UI. |
| PostgreSQL + pgvector | SQLite (`node:sqlite`, WAL mode) + persisted float vectors | Zero external daemon required, ACID transactions, parameterized SQL, instant portability. Reference PostgreSQL + `pgvector` DDL is included in `docs/DATABASE_SCHEMA.sql`. |
| PyMuPDF / pdfplumber | `pdfjs-dist` (legacy ESM) + `pdf-lib` | Pure JS page-by-page extraction with bounded memory (`1,133.8 pages/s`, `882 ms`, `641.1 MB` RSS measured on a real 1,000-page PDF) + real line `bbox` geometry extraction. |
| Tesseract / OpenCV | Ghostscript `9.55.0` + `sharp` + Gemini Vision OCR (`pdf-lib` fallback) | Ghostscript rasterizes scanned PDF pages safely (`-dSAFER`), `sharp` scores/upscales/enhances scans, and Gemini Vision handles OCR + structured JSON extraction. |
| Celery + Redis | SQLite-persisted async job queue (`server/queue.ts`) | Zero external broker dependency; automatically re-queues interrupted `queued`/`running` jobs on startup up to `max_attempts`. |

## Quick Start

```bash
npm install
cp .env.example .env   # Configure GEMINI_API_KEY (optional: GEMINI_EXTRACTION_MODEL, AUTH_REQUIRED, ADMIN_PASSCODE)
npm run dev            # Runs Express API + Vite SPA at http://localhost:3000
```

## Verification & Evaluation

```bash
npm run lint                                                                      # TypeScript check
npx --yes tsx --test src/lib/*.test.ts                                            # Unit test suites
npx --yes tsx --test scripts/integration.test.ts                                  # Integration & API tests
npx --yes tsx scripts/evaluate.ts                                                 # Regenerates data/evaluation-report.json & docs/EVALUATION_REPORT.md
```

See actual measured results in [`docs/EVALUATION_REPORT.md`](docs/EVALUATION_REPORT.md).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Pipeline diagram, scaling strategy, and module breakdown
- [`docs/DATABASE_SCHEMA.sql`](docs/DATABASE_SCHEMA.sql) — Relational SQLite & reference PostgreSQL/`pgvector` DDL
- [`docs/API.md`](docs/API.md) — REST API reference & upload limit error codes
- [`docs/AUTH.md`](docs/AUTH.md) — Authentication, env var behavior matrix, RBAC table, and security checklist
- [`docs/AI_PROMPTS.md`](docs/AI_PROMPTS.md) — System instructions and JSON schema used for extraction
- [`docs/EVALUATION_REPORT.md`](docs/EVALUATION_REPORT.md) — Actual measured benchmarks and accuracy report
- [`docs/AI_DISCLOSURE.md`](docs/AI_DISCLOSURE.md) — Transparent AI-assisted development disclosure

## Known Limitations & Honest Disclosures

- **Bounding-Box Availability**: Real normalized SVG bounding boxes (`bbox`) are emitted only when text lines match native digital PDF `pdfjs-dist` item coordinates. Scanned/OCR pages, images, spreadsheets, and legacy fixtures without geometry show honest page + verbatim snippet evidence without fabricated coordinates.
- **IMAP Authentication Scope**: Built-in IMAP uses Node TLS/TCP (`IMAP4rev1` `LOGIN` username/password over implicit TLS or plain TCP). OAuth2 `XOAUTH2` (needed for some passwordless M365/Google Workspace tenants) is not built-in; use `.eml` upload or `POST /api/email/inbound` webhook forwarding in those environments.
- **Scanned-PDF OCR Limit**: OCR processes up to **1000 scanned pages per job** (`MAX_SCANNED_OCR_PAGES_PER_JOB`) sequentially in 15-page batches (`SCANNED_OCR_BATCH_SIZE`), one page in memory at a time, with batch progress. Pages beyond 1000 are noted in `quality_notes`. A 1000-page scanned job will take substantial time and Gemini API quota/cost.
- **Encrypted PDFs**: Password-protected/encrypted PDFs are detected and rejected cleanly (`ENCRYPTED_PDF`, HTTP `422` on reprocess). No password-unlock UI or decryption flow exists.
- **Sharp Quality Heuristic**: `quality_score` reflects sharpness/contrast heuristics and can score sparse clean white-background pages low (e.g., `25%`) even when Gemini OCR confidence is high (`99%`).
- **Evaluation Scope**: The `100%` accuracy / `100%` fixture pass metrics in [`docs/EVALUATION_REPORT.md`](docs/EVALUATION_REPORT.md) come from a **small synthetic fixture set** — not a real-world production accuracy guarantee on noisy scans or handwriting.
- **Storage & Queue Trade-offs**: Uses SQLite (`node:sqlite`, WAL mode) and an in-process queue with SQLite startup recovery for zero-daemon portability. Multi-node production deployments should migrate to PostgreSQL/`pgvector` + Redis/Celery.

## Security Notes

- API keys (`GEMINI_API_KEY`) and IMAP/webhook credentials are read/stored exclusively on the server and never returned in client responses or bundled into client assets.
- All file paths are confined to `DATA_DIR/uploads` with `path.basename` and `path.sep` boundary validation.
- All SQL queries use bound parameters (`?`).
- Open preview mode is enabled by default (`AUTH_REQUIRED="false"`). When `AUTH_REQUIRED="true"` with `ADMIN_PASSCODE`, all document, result, search, history, settings, export, and download GET routes as well as mutating routes require a valid signed session (`401` JSON otherwise). See [`docs/AUTH.md`](docs/AUTH.md) before public deployment.
