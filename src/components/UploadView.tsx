import React, { useEffect, useRef, useState } from 'react';
import { FileUp, Loader2, Trash2, UploadCloud } from 'lucide-react';
import { api } from '../api';
import { formatBytes } from '../lib/format';
import type { DocumentRecord, NavPage } from '../lib/types';
import { PageHeader, StatusText } from './ui';

interface UploadViewProps {
  onUploaded: (message: string) => void;
  onError: (message: string) => void;
  onNavigate: (page: NavPage) => void;
  onOpenDocument: (id: string) => void;
}

const ACCEPTED_EXTS = '.pdf,.jpg,.jpeg,.png,.tif,.tiff,.xlsx,.xls,.csv,.eml';

export function UploadView({ onUploaded, onError, onNavigate, onOpenDocument }: UploadViewProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState<number>(100);
  const [maxFiles, setMaxFiles] = useState<number>(25);
  const [ocrPageCap, setOcrPageCap] = useState<number>(15);
  const [ocrRenderer, setOcrRenderer] = useState<string>('Ghostscript + Sharp + Gemini Vision');
  const [results, setResults] = useState<
    Array<{ document: DocumentRecord; job_id: string | null; accepted: boolean }>
  >([]);

  useEffect(() => {
    void api
      .getSettings()
      .then((res) => {
        setMaxFileSizeMb(res.settings.max_file_size_mb);
        if (res.capabilities.max_upload_files) setMaxFiles(res.capabilities.max_upload_files);
        if (res.capabilities.ocr_page_cap) setOcrPageCap(res.capabilities.ocr_page_cap);
        if (res.capabilities.ocr_renderer) setOcrRenderer(res.capabilities.ocr_renderer);
      })
      .catch(() => {
        // Keep safe defaults aligned with backend DEFAULT_SETTINGS if settings request fails temporarily
      });
  }, []);

  const addFiles = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;
    setSelectedFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const next = [...prev];
      for (const f of arr) {
        const key = `${f.name}:${f.size}`;
        if (!seen.has(key)) {
          next.push(f);
          seen.add(key);
        }
      }
      return next.slice(0, maxFiles);
    });
  };

  const removeFile = (index: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleUpload = async () => {
    if (selectedFiles.length === 0) return;
    setUploading(true);
    try {
      const res = await api.uploadDocuments(selectedFiles);
      setResults((prev) => [...res.results, ...prev]);
      setSelectedFiles([]);
      if (inputRef.current) inputRef.current.value = '';
      onUploaded(
        `Uploaded ${res.uploaded_count} file${res.uploaded_count === 1 ? '' : 's'}: ${res.accepted_count} queued, ${res.rejected_count} rejected.`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Document Upload"
        subtitle="Batch upload invoices, scanned images, multi-page PDFs, Excel workbooks, CSV files, or .eml email files (extracts invoice attachments automatically)."
        action={
          <button
            type="button"
            onClick={() => onNavigate('queue')}
            className="px-3.5 py-2 text-xs font-medium text-[#475569] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg transition-colors whitespace-nowrap"
          >
            View processing queue
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-white border border-[#DFE6E2] rounded-xl p-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              addFiles(e.dataTransfer.files);
            }}
            className={`border border-dashed rounded-xl px-6 py-12 text-center transition-colors ${
              dragging ? 'border-[#059669] bg-[#ECFDF5]/60' : 'border-[#CBD5E1] bg-[#F8FAF9]'
            }`}
          >
            <UploadCloud className="w-8 h-8 text-[#047857] mx-auto" aria-hidden="true" />
            <h2 className="mt-3 text-sm font-semibold text-[#0F1C17]">
              Drop documents here or browse your computer
            </h2>
            <p className="mt-1 text-xs text-[#556860]">
              Accepted formats: PDF, JPG, PNG, TIFF, XLSX, XLS, CSV, EML · Max{' '}
              <span className="font-medium text-[#0F1C17]">{maxFileSizeMb} MB per file</span> · Up to{' '}
              <span className="font-medium text-[#0F1C17]">{maxFiles} files per batch</span> ·
              Magic-byte integrity verified
            </p>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={ACCEPTED_EXTS}
              aria-label="Choose document files to upload"
              className="sr-only"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
              }}
            />
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="mt-5 px-4 py-2 text-xs font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F1F5F9] rounded-lg transition-colors"
            >
              Select Files
            </button>
          </div>

          {selectedFiles.length > 0 && (
            <div className="mt-6">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Ready to upload ({selectedFiles.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedFiles([])}
                  className="text-xs font-medium text-[#64748B] hover:text-[#0F172A]"
                >
                  Clear list
                </button>
              </div>
              <ul className="divide-y divide-[#E2E8F0] border-y border-[#E2E8F0]">
                {selectedFiles.map((file, idx) => (
                  <li key={`${file.name}-${idx}`} className="py-2.5 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileUp className="w-4 h-4 text-[#64748B] shrink-0" aria-hidden="true" />
                      <span className="text-sm text-[#0F172A] truncate">{file.name}</span>
                      <span className="text-xs text-[#64748B] font-mono tabular-nums shrink-0">
                        {formatBytes(file.size)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFile(idx)}
                      aria-label={`Remove ${file.name}`}
                      className="p-1.5 text-[#64748B] hover:text-[#B91C1C] rounded-md transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>

              <div className="mt-4 flex items-center justify-end gap-3">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleUpload}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                >
                  {uploading && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  {uploading ? 'Uploading & queueing…' : `Upload & Process (${selectedFiles.length})`}
                </button>
              </div>
            </div>
          )}
        </section>

        <aside className="bg-white border border-[#DFE6E2] rounded-xl p-5 h-fit">
          <h2 className="text-sm font-semibold text-[#0F1C17]">Pipeline Safeguards</h2>
          <dl className="mt-4 space-y-3 text-xs">
            <div className="pb-3 border-b border-[#DFE6E2]">
              <dt className="font-medium text-[#0F1C17]">Corruption & spoofing detection</dt>
              <dd className="mt-0.5 text-[#556860]">
                Inspects PDF, JPEG, PNG, TIFF, ZIP/XLSX, and OLE2/XLS magic bytes before queueing, plus MIME parsing for <span className="font-mono">.eml</span> attachments. Empty or truncated files are flagged immediately.
              </dd>
            </div>
            <div className="pb-3 border-b border-[#DFE6E2]">
              <dt className="font-medium text-[#0F1C17]">Large PDF chunking</dt>
              <dd className="mt-0.5 text-[#556860]">
                Extracts pages incrementally in bounded batches and filters financial candidate pages before calling Gemini—never dumps 1,000 pages in one prompt.
              </dd>
            </div>
            <div className="pb-3 border-b border-[#DFE6E2]">
              <dt className="font-medium text-[#0F1C17]">Scanned PDF &amp; image OCR</dt>
              <dd className="mt-0.5 text-[#556860]">
                Uses <span className="font-medium text-[#2F4039]">{ocrRenderer}</span> (pure-JS{' '}
                <span className="font-mono">pdf-lib</span> single-page fallback if Ghostscript is unavailable).
                Limited to the <span className="font-medium text-[#2F4039]">first {ocrPageCap} scanned pages per job</span>;
                any remaining scanned pages are deferred with an explicit note to protect latency and memory.
              </dd>
            </div>
            <div className="pb-3 border-b border-[#DFE6E2]">
              <dt className="font-medium text-[#0F1C17]">Known limitations &amp; dependencies</dt>
              <dd className="mt-0.5 text-[#556860]">
                Password-protected/encrypted PDFs are rejected (no password-unlock flow). Live OCR, extraction,
                and semantic search depend on server-side Gemini API quota, latency, and cost.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-[#0F1C17]">Null-safe extraction</dt>
              <dd className="mt-0.5 text-[#556860]">
                Unavailable fields return explicit null values with confidence scores and verbatim source snippets for human review.
              </dd>
            </div>
          </dl>
        </aside>
      </div>

      {results.length > 0 && (
        <section className="mt-6 bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#DFE6E2]">
            <h2 className="text-sm font-semibold text-[#0F1C17]">Recent Upload Outcomes</h2>
          </div>
          <div className="overflow-x-auto data-scroll">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#DFE6E2] text-xs font-medium text-[#556860] bg-[#F8FAF9]">
                  <th className="px-5 py-2.5">File</th>
                  <th className="px-4 py-2.5">Format</th>
                  <th className="px-4 py-2.5 text-right">Size</th>
                  <th className="px-4 py-2.5">Outcome</th>
                  <th className="px-4 py-2.5">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EDF1EF]">
                {results.map((r) => (
                  <tr key={r.document.id} className="hover:bg-[#F6FBF8]">
                    <td className="px-5 py-3">
                      <button
                        type="button"
                        onClick={() => onOpenDocument(r.document.id)}
                        className="font-medium text-[#0F1C17] hover:text-[#047857] text-left"
                      >
                        {r.document.original_name}
                      </button>
                      {r.document.source_email_metadata && (
                        <div className="text-[11px] font-mono text-[#065F46] mt-0.5">
                          Email ({r.document.source_email_metadata.source_type ?? 'eml'}):{' '}
                          {r.document.source_email_metadata.from ?? 'unknown'} · &ldquo;
                          {r.document.source_email_metadata.subject ?? 'No subject'}&rdquo;
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#475569] uppercase font-mono">
                      {r.document.file_type}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#475569] font-mono tabular-nums text-right">
                      {formatBytes(r.document.file_size)}
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={r.accepted ? 'queued' : 'failed'} />
                    </td>
                    <td className="px-4 py-3 text-xs text-[#556860]">
                      {r.accepted
                        ? 'Queued for asynchronous extraction'
                        : r.document.error_message ?? 'Rejected by file integrity check'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
