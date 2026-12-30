import React from 'react';
import {
  Clock,
  FileCheck2,
  FileSpreadsheet,
  Files,
  GitCompareArrows,
  History,
  LayoutDashboard,
  ScanSearch,
  Search,
  Settings,
  UploadCloud,
  X,
} from 'lucide-react';
import type { NavPage } from '../lib/types';

export interface NavItem {
  id: NavPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  badgeTone?: 'muted' | 'warn' | 'emerald';
}

export interface SidebarRuntimeInfo {
  databaseEngine?: string;
  extractionModel?: string;
  embeddingModel?: string;
  embeddedCount?: number;
}

interface SidebarProps {
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  totalDocuments?: number;
  openIssuesCount: number;
  activeJobsCount: number;
  runtimeInfo?: SidebarRuntimeInfo;
}

export function Sidebar({
  activePage,
  onNavigate,
  mobileOpen,
  onCloseMobile,
  totalDocuments,
  openIssuesCount,
  activeJobsCount,
  runtimeInfo,
}: SidebarProps) {
  const navGroups: Array<{ label: string; items: NavItem[] }> = [
    {
      label: 'Operations',
      items: [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'upload', label: 'Document Upload', icon: UploadCloud },
        {
          id: 'documents',
          label: 'All Documents',
          icon: Files,
          badge: totalDocuments !== undefined ? totalDocuments : undefined,
          badgeTone: 'muted',
        },
        {
          id: 'queue',
          label: 'Processing Queue',
          icon: Clock,
          badge: activeJobsCount > 0 ? activeJobsCount : undefined,
          badgeTone: 'emerald',
        },
      ],
    },
    {
      label: 'Intelligence',
      items: [
        { id: 'extraction', label: 'Extraction Results', icon: FileCheck2 },
        {
          id: 'validation',
          label: 'Validation Center',
          icon: FileSpreadsheet,
          badge: openIssuesCount > 0 ? openIssuesCount : undefined,
          badgeTone: 'warn',
        },
        { id: 'cross-verify', label: 'Cross Verification', icon: GitCompareArrows },
        { id: 'search', label: 'Search Documents', icon: Search },
      ],
    },
    {
      label: 'Governance',
      items: [
        { id: 'history', label: 'Processing History', icon: History },
        { id: 'settings', label: 'System Settings', icon: Settings },
      ],
    },
  ];

  const handleSelect = (page: NavPage) => {
    onNavigate(page);
    onCloseMobile();
  };

  const dbLabel = runtimeInfo?.databaseEngine?.toLowerCase().includes('sqlite')
    ? 'SQLite WAL'
    : runtimeInfo?.databaseEngine || 'Document Store';

  const navContent = (
    <div
      className="flex flex-col h-full text-[#14201B] border-r border-[#DCE5E0] shadow-[1px_0_0_rgba(6,42,32,0.03)]"
      style={{
        background: 'linear-gradient(180deg, #FFFFFF 0%, #F4FAF7 100%)',
      }}
    >
      <div className="flex items-center justify-between px-5 pt-4 pb-4 border-b border-[#E3EBE7] shrink-0">
        <button
          type="button"
          onClick={() => handleSelect('dashboard')}
          className="flex items-center gap-3 text-left whitespace-nowrap shrink-0"
        >
          <span
            aria-hidden="true"
            className="w-[34px] h-[34px] rounded-[9px] text-white flex items-center justify-center shrink-0"
            style={{
              background: 'linear-gradient(135deg, #10B981, #047857)',
              boxShadow: '0 2px 8px rgba(5, 150, 105, 0.25)',
            }}
          >
            <ScanSearch className="w-[18px] h-[18px]" strokeWidth={2.25} />
          </span>
          <span className="leading-tight">
            <span className="block text-[15.5px] font-bold tracking-tight text-[#14201B] font-display">
              InvoiceLens AI
            </span>
            <span className="block text-[11px] font-medium text-[#4D635A] tracking-[0.01em]">
              Document Intelligence
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 rounded-md text-[#4D635A] hover:text-[#14201B] hover:bg-[#EEF6F2]"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-3 py-2.5">
        {navGroups.map((group) => (
          <div key={group.label} className="mb-2">
            <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#556B62]">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.id;
                const badgeClass =
                  item.badgeTone === 'warn'
                    ? 'text-[#B45309] font-semibold'
                    : item.badgeTone === 'emerald'
                      ? 'text-[#047857] font-semibold'
                      : 'text-[#334840] font-semibold';

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[13.5px] transition-colors whitespace-nowrap min-h-[38px] border-l-[3px] ${
                      active
                        ? 'bg-[#D1FAE5]/75 text-[#047857] border-l-[#059669] font-semibold'
                        : 'text-[#14201B] border-l-transparent font-medium hover:text-[#0F1C17] hover:bg-[#EEF6F2]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-[#059669]' : 'text-[#4D635A]'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.badge !== undefined && (
                      <span className={`font-mono text-[11.5px] tabular-nums shrink-0 ${badgeClass}`}>
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="mx-3 mb-3.5 p-3 rounded-[10px] bg-[#F4F9F6] border border-[#DCE5E0] shrink-0">
        <div className="text-[12px] font-semibold text-[#14201B]">Runtime Engine</div>
        <div className="mt-1 font-mono text-[11px] leading-[1.6] text-[#445A51] break-words">
          <div>{dbLabel}</div>
          {runtimeInfo?.extractionModel && <div>{runtimeInfo.extractionModel}</div>}
          {runtimeInfo?.embeddingModel && (
            <div>
              {runtimeInfo.embeddingModel}
              {runtimeInfo.embeddedCount !== undefined ? ` (${runtimeInfo.embeddedCount} docs)` : ''}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-[244px] shrink-0 h-screen sticky top-0">
        {navContent}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0F1C17]/40 backdrop-blur-[1px]"
            aria-hidden="true"
            onClick={onCloseMobile}
          />
          <aside className="relative z-10 w-[264px] max-w-[85vw] h-full shadow-xl">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
}
