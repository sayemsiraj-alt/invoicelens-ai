import React, { useState } from 'react';
import { Database, Loader2, Search } from 'lucide-react';
import { api } from '../api';
import { formatCurrency } from '../lib/format';
import type { SearchResultItem } from '../lib/types';
import { EmptyState, PageHeader, StatusText } from './ui';

interface SearchViewProps {
  onOpenDocument: (id: string) => void;
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

export function SearchView({ onOpenDocument, onNotify }: SearchViewProps) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'hybrid' | 'keyword' | 'semantic'>('hybrid');
  const [fileType, setFileType] = useState('all');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [semanticError, setSemanticError] = useState<string | null>(null);
  const [indexedCount, setIndexedCount] = useState<number | undefined>(undefined);

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q) return;
    setLoading(true);
    setSemanticError(null);
    try {
      const res = await api.searchDocuments(q, mode, fileType);
      setResults(res.items);
      setSemanticError(res.semantic_error);
      setIndexedCount(res.indexed_count);
      setSearched(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleReindex = async () => {
    setIndexing(true);
    try {
      const res = await api.reindexEmbeddings();
      setIndexedCount(res.indexed);
      if (res.errors > 0) {
        onNotify('info', `Indexed ${res.indexed} document(s), ${res.errors} failed: ${res.last_error ?? 'unknown'}`);
      } else {
        onNotify('success', `Generated Gemini embeddings for ${res.indexed} document(s).`);
      }
      if (query.trim()) {
        void handleSearch();
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Embedding indexing failed.');
    } finally {
      setIndexing(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Search Documents"
        subtitle="Keyword search over extracted text and metadata, paired with Gemini semantic vector similarity."
        action={
          <button
            type="button"
            disabled={indexing}
            onClick={handleReindex}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#0F172A] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg disabled:opacity-60 whitespace-nowrap"
          >
            {indexing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
            Index Documents
          </button>
        }
      />

      <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 mb-6">
        <form onSubmit={handleSearch} className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder='Try "cloud hosting", "INV-2026-2088", "freight customs", or "packaging VAT"…'
                aria-label="Search documents"
                className="w-full pl-10 pr-4 py-2.5 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[#0F172A] placeholder:text-[#64748B]"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-lg whitespace-nowrap"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              Search
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg">
              {(
                [
                  { id: 'hybrid', label: 'Hybrid' },
                  { id: 'keyword', label: 'Keyword' },
                  { id: 'semantic', label: 'Semantic' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setMode(t.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                    mode === t.id ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#475569]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              {indexedCount !== undefined && (
                <span className="text-xs text-[#64748B] tabular-nums">
                  {indexedCount} embedded doc{indexedCount === 1 ? '' : 's'}
                </span>
              )}
              <select
                aria-label="Filter search by file format"
                value={fileType}
                onChange={(e) => setFileType(e.target.value)}
                className="px-3 py-1.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[#0F172A]"
              >
                <option value="all">All formats</option>
                <option value="pdf">PDF</option>
                <option value="jpg">JPG</option>
                <option value="png">PNG</option>
                <option value="tiff">TIFF</option>
                <option value="xlsx">XLSX</option>
                <option value="csv">CSV</option>
              </select>
            </div>
          </div>
        </form>

        {semanticError && (
          <p className="mt-3 text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-3.5 py-2">
            Semantic search note: {semanticError}
          </p>
        )}
      </section>

      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        {!searched ? (
          <EmptyState
            title="Search your entire document archive"
            description="Run exact keyword lookups for invoice numbers and vendors, or click Index Documents to enable Gemini semantic search for natural-language queries."
          />
        ) : results.length === 0 ? (
          <EmptyState
            title={`No results for "${query}"`}
            description="Try a broader phrase, switch to Keyword mode, or click Index Documents to compute vector embeddings."
          />
        ) : (
          <ul className="divide-y divide-[#E2E8F0]">
            {results.map((r) => (
              <li key={r.document_id} className="px-5 py-4 hover:bg-[#F8FAFC] transition-colors">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenDocument(r.document_id)}
                      className="text-sm font-semibold text-[#0F172A] hover:text-[#1D4ED8] text-left"
                    >
                      {r.filename}
                    </button>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#64748B] tabular-nums">
                      <span className="uppercase font-mono">{r.file_type}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{r.invoice_number ?? 'No invoice #'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{r.supplier_name ?? 'Unknown supplier'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[#0F172A]">
                        {formatCurrency(r.total, r.currency)}
                      </span>
                      {r.matched_page && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Page {r.matched_page}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    <StatusText status={r.status} />
                    <div className="text-right font-mono text-xs tabular-nums">
                      <div className="font-semibold text-[#0F172A]">
                        {(r.score * 100).toFixed(1)}%
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        {r.match_type}
                        {r.semantic_score > 0 ? ` · sem ${(r.semantic_score * 100).toFixed(0)}%` : ''}
                      </div>
                    </div>
                  </div>
                </div>
                {r.snippet && (
                  <p className="mt-2 text-xs text-[#475569] font-mono bg-[#F8FAFC] border border-[#E2E8F0] rounded px-3 py-2 line-clamp-2">
                    {r.snippet}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
