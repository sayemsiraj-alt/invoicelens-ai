# Measured Evaluation Report

Generated: 2026-12-29T20:05:55.696Z
Runtime: Node v22.24.0 (linux-x64)
Ghostscript: 9.55.0
Gemini Configured: Yes (`gemini-3.5-flash-lite`, `gemini-embedding-2`)

## Summary Metrics (Actual Measured)

- **Fixture Success Rate**: 100% (12/12)
- **Fixture Failure Rate**: 0%
- **AI Field Extraction Accuracy (Digital + Scanned PDF)**: 100% (16/16 exact matches)
- **Average Processing Time (all fixtures incl. live OCR)**: 1014 ms
- **1,000-Page PDF Parsing**: 1000 pages in 902 ms (1108.6 pages/s, RSS 629.4 MB)

## Format & Integrity Results

| Fixture | Format | Expected | Actual | Time (ms) | Pages/Sheets | Notes |
| --- | --- | --- | --- | ---: | ---: | --- |
| invoice_digital.pdf | PDF | success | success | 2044 | 1 | Native text extracted cleanly |
| invoice_scanned_only.pdf | PDF | success | success | 8336 | 1 | OCR via ghostscript+sharp+gemini-3.5-flash-lite: 100% keyword recall, 100% exact fields |
| stress_1000_pages.pdf | PDF | success | success | 902 | 1000 | 1108.6 pages/s · RSS 629 MB |
| scan.jpg | JPG | success | success | 232 | 1 | Quality score 75% (exif_autorotate, upscale_1600x569, grayscale, contrast_normalize, sharpen, convert_png) |
| low_quality.png | PNG | success | success | 147 | 1 | Low-quality flagged (20%); upscaled & sharpened |
| archive.tiff | TIFF | success | success | 235 | 1 | TIFF converted to PNG (900x320) |
| ledger.xlsx | XLSX | success | success | 17 | 2 | Parsed 2 sheets, 2 invoice rows (Meta skipped) |
| legacy.xls | XLS | success | success | 9 | 2 | OLE2 BIFF8 parsed (2 rows) |
| export.csv | CSV | success | success | 5 | 1 | RFC-4180 BOM stripped, 2 rows parsed |
| corrupt.pdf | PDF | rejected | rejected | 0 | 0 | CORRUPTED_PDF |
| encrypted.pdf | PDF | rejected | rejected | 244 | 0 | ENCRYPTED_PDF |
| empty.csv | CSV | rejected | rejected | 0 | 0 | EMPTY_FILE |

## Measured OCR Accuracy (Scanned PDF & Image Fixtures)

| Fixture | Format | Engine | OCR Chars | Keyword Recall | Field Exact Match | Time (ms) | Missed Keywords | Notes |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| invoice_scanned_only.pdf | pdf (image-only) | ghostscript+sharp+gemini-3.5-flash-lite | 313 | 100% | 100% | 8336 | none | OCR conf 99%, sharp QA 25% |
| scan.jpg | jpg | sharp+gemini-3.5-flash-lite | 101 | 100% | 100% | 6425 | none | OCR conf 100% |

## Field Extraction Accuracy

| Fixture | Field | Expected | Actual | Exact Match | Method |
| --- | --- | --- | --- | --- | --- |
| invoice_scanned_only.pdf | invoice_number | INV-SCAN-4410 | INV-SCAN-4410 | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_scanned_only.pdf | invoice_date | 2026-12-05 | 2026-12-05 | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_scanned_only.pdf | supplier_name | Harborview Freight Services LLC | HARBORVIEW FREIGHT SERVICES LLC | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_scanned_only.pdf | customer_name | Northstar Industrial Group | Northstar Industrial Group | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_scanned_only.pdf | subtotal | 1200 | 1200 | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_scanned_only.pdf | tax | 96 | 96 | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_scanned_only.pdf | total | 1296 | 1296 | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_scanned_only.pdf | currency | USD | USD | YES | ghostscript+sharp+gemini-3.5-flash-lite |
| invoice_digital.pdf | invoice_number | INV-EVAL-7701 | INV-EVAL-7701 | YES | gemini-3.5-flash-lite |
| invoice_digital.pdf | invoice_date | 2026-11-28 | 2026-11-28 | YES | gemini-3.5-flash-lite |
| invoice_digital.pdf | supplier_name | Orion Precision Components Inc | ORION PRECISION COMPONENTS INC | YES | gemini-3.5-flash-lite |
| invoice_digital.pdf | customer_name | Meridian Logistics Corp | Meridian Logistics Corp | YES | gemini-3.5-flash-lite |
| invoice_digital.pdf | subtotal | 1500 | 1500 | YES | gemini-3.5-flash-lite |
| invoice_digital.pdf | tax | 150 | 150 | YES | gemini-3.5-flash-lite |
| invoice_digital.pdf | total | 1650 | 1650 | YES | gemini-3.5-flash-lite |
| invoice_digital.pdf | currency | USD | USD | YES | gemini-3.5-flash-lite |

## Deterministic Validation Matrix

| Test Case | Expected Category | Actual Categories | Passed |
| --- | --- | --- | --- |
| Missing invoice_number | missing_field | missing_field | PASS |
| Line item math mismatch | line_item_mismatch | line_item_mismatch, subtotal_mismatch | PASS |
| Total mismatch | total_mismatch | total_mismatch | PASS |
| Currency mismatch | currency_mismatch | currency_mismatch | PASS |
| Duplicate invoice | duplicate_invoice | duplicate_invoice | PASS |
| Invalid date | date_invalid | date_invalid | PASS |

## Scope & Known Limitations

- **Synthetic Fixture Scope**: The 100% fixture success rate and field-extraction exact-match percentages above reflect a **small synthetic fixture set** (12 generated files; 16 checked fields across 1 digital PDF and 1 scanned PDF). They are **not** a guarantee of real-world production accuracy on skewed/low-DPI scans, handwriting, complex multi-column tables, or non-English invoices.
- **Scanned-PDF OCR Limit**: Production pipeline OCRs up to **1000 scanned pages per job** in sequential 15-page batches; pages beyond 1000 are noted. Large scanned jobs take longer and use more API quota.
- **Encrypted PDFs**: Password-protected PDFs are detected and rejected (`ENCRYPTED_PDF`) with no password-unlock flow.
- **Sharp Quality Heuristic**: The `sharp` image quality score is a sharpness/contrast heuristic and can score clean, sparse white-background pages low (e.g., `25%`) even when Gemini Vision OCR confidence is high (`99%`).
- **External API Dependency**: OCR, structured extraction, and semantic embeddings depend on server-side Gemini API quota, latency, and cost.
- **Runtime Storage/Queue**: Measured on SQLite (`node:sqlite` WAL mode) with an in-process restart-recovered queue rather than PostgreSQL/`pgvector` + Redis/Celery.
