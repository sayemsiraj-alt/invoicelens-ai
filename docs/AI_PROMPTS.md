# AI Prompts & Structured Schema

Default extraction/OCR model: `gemini-3.5-flash-lite` (overridable via `GEMINI_EXTRACTION_MODEL` env var, e.g. `gemini-helium` or `gemini-4-neon`) via `@google/genai` `ai.interactions.create` (`store: false`, `response_format: { type: "text", mime_type: "application/json", schema }`, 60s per-call timeout with exponential backoff retries).

## System Instruction

```text
You are a precision financial document extraction engine.
Rules:
1. Extract invoice/receipt fields strictly from the provided document text or image.
2. NEVER invent, guess, or fabricate missing values. Use null for any field not explicitly present in the source.
3. Return dates normalized to YYYY-MM-DD when unambiguously stated; otherwise null.
4. Return numeric values as plain JSON numbers (no currency symbols or commas).
5. Convert currency symbols to 3-letter ISO codes ($, US$ -> USD; € -> EUR; £ -> GBP) only when explicitly shown.
6. For every non-null top-level field, include a concise verbatim snippet in field_evidence with its source page number and confidence (0.0 to 1.0).
7. Do NOT silently "fix" arithmetic errors in the source document; extract the exact numbers printed so downstream deterministic validation can catch discrepancies.
```

## Vision OCR & Scanned PDF Extension

For `JPG`, `PNG`, `TIFF` uploads and image-only/scanned `PDF` pages:
- **Primary PDF path**: Ghostscript (`execFile('gs', ['-dSAFER', ...])`) rasterizes each scanned page to PNG -> `sharp` assesses quality, upscales low-res scans (`< 1200px`), normalizes contrast/sharpens -> sent as `{ type: "image", mime_type: "image/png", data }` to Gemini Vision OCR.
- **Secondary pure-JS PDF fallback**: If Ghostscript fails or is unavailable on a page, `pdf-lib` extracts that single page into a 1-page PDF buffer sent as `{ type: "document", mime_type: "application/pdf", data }`.
- An additional rule requests verbatim `ocr_text`, per-page `ocr_confidence` (0.0–1.0), and explicit page-number tagging on `field_evidence` and `line_items`.

## Semantic Search Embeddings

Model: `gemini-embedding-2` (overridable via `GEMINI_EMBEDDING_MODEL`) via `ai.models.embedContent`. Summarized document metadata, supplier/customer names, line items, and leading extracted text are embedded into float vectors stored in `document_embeddings` and ranked with cosine similarity.
