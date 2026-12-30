import React from 'react';
import { Menu, Plus, Search } from 'lucide-react';
import type { NavPage } from '../lib/types';

const PAGE_LABELS: Record<NavPage, string> = {
  dashboard: 'Dashboard',
  upload: 'Document Upload',
  documents: 'All Documents',
  queue: 'Processing Queue',
  extraction: 'Extraction Results',
  validation: 'Validation Center',
  'cross-verify': 'Cross Verification',
  search: 'Search Documents',
  history: 'Processing History',
  settings: 'System Settings',
};

interface TopBarProps {
  activePage: NavPage;
  activeDocumentName?: string | null;
  onOpenMobile: () => void;
  onNavigate: (page: NavPage) => void;
}

export function TopBar({ activePage, activeDocumentName, onOpenMobile, onNavigate }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 h-[60px] bg-white border-b border-[#DFE6E2] px-4 sm:px-7 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobile}
          aria-label="Open navigation menu"
          className="lg:hidden p-2 -ml-2 rounded-md text-[#2F4039] hover:text-[#0F1C17] hover:bg-[#F4F7F5] shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>

        <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-[13px] min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            className="text-[#556860] hover:text-[#047857] transition-colors whitespace-nowrap shrink-0 hidden sm:inline"
          >
            Workspace
          </button>
          <span className="text-[#C8D3CD] hidden sm:inline" aria-hidden="true">
            /
          </span>
          <span className="font-semibold text-[#0F1C17] whitespace-nowrap truncate">
            {PAGE_LABELS[activePage]}
          </span>
          {activePage === 'extraction' && activeDocumentName && (
            <>
              <span className="text-[#C8D3CD] hidden md:inline" aria-hidden="true">
                /
              </span>
              <span className="text-[#556860] truncate max-w-[260px] hidden md:inline font-mono text-xs">
                {activeDocumentName}
              </span>
            </>
          )}
        </nav>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {activePage !== 'search' && (
          <button
            type="button"
            onClick={() => onNavigate('search')}
            aria-label="Search documents"
            className="flex items-center gap-2 h-9 px-3 text-[12.5px] font-medium text-[#556860] bg-[#F8FAF9] hover:bg-[#ECFDF5] hover:text-[#047857] hover:border-[#A7F3D0] border border-[#DFE6E2] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Search invoices, vendors…</span>
          </button>
        )}
        {activePage !== 'upload' && (
          <button
            type="button"
            onClick={() => onNavigate('upload')}
            className="flex items-center gap-1.5 h-9 px-3.5 text-[12.5px] font-semibold text-white bg-[#059669] hover:bg-[#047857] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Upload Batch</span>
          </button>
        )}
      </div>
    </header>
  );
}
