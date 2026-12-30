/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { api, onUnauthorized, setAuthToken } from './api';
import { CrossVerifyView } from './components/CrossVerifyView';
import { DashboardView } from './components/DashboardView';
import { DocumentsView } from './components/DocumentsView';
import { ExtractionView } from './components/ExtractionView';
import { HistoryView } from './components/HistoryView';
import { QueueView } from './components/QueueView';
import { SearchView } from './components/SearchView';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { ToastNotice } from './components/ui';
import { UploadView } from './components/UploadView';
import { ValidationView } from './components/ValidationView';
import type { DashboardSummary, NavPage } from './lib/types';

const VALID_PAGES = new Set<NavPage>([
  'dashboard',
  'upload',
  'documents',
  'queue',
  'extraction',
  'validation',
  'cross-verify',
  'search',
  'history',
  'settings',
]);

interface SpaHistoryState {
  __invoicelens: true;
  __sentinel?: boolean;
  page: NavPage;
  docId: string | null;
}

function parseLocation(): { page: NavPage; docId: string | null } {
  if (typeof window === 'undefined') {
    return { page: 'dashboard', docId: null };
  }
  const params = new URLSearchParams(window.location.search);
  const queryDoc = params.get('doc')?.trim() || null;
  const queryView = params.get('view')?.trim() as NavPage | undefined;

  const cleanPath = window.location.pathname.replace(/\/+$/, '') || '/';
  const slug = cleanPath === '/' ? 'dashboard' : cleanPath.slice(1).split('/')[0];

  if (VALID_PAGES.has(slug as NavPage)) {
    return { page: slug as NavPage, docId: slug === 'extraction' ? queryDoc : queryDoc };
  }
  if (queryView && VALID_PAGES.has(queryView)) {
    return { page: queryView, docId: queryDoc };
  }
  return { page: 'dashboard', docId: queryDoc };
}

function buildRouteUrl(page: NavPage, docId: string | null): string {
  const basePath = page === 'dashboard' ? '/' : `/${page}`;
  if (page === 'extraction' && docId) {
    return `${basePath}?doc=${encodeURIComponent(docId)}`;
  }
  return basePath;
}

export default function App() {
  const initialRouteRef = useRef(parseLocation());
  const [activePage, setActivePage] = useState<NavPage>(initialRouteRef.current.page);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(initialRouteRef.current.docId);
  const [selectedDocName, setSelectedDocName] = useState<string | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [authRequiredLocked, setAuthRequiredLocked] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [actorNameInput, setActorNameInput] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [runtimeMeta, setRuntimeMeta] = useState<{
    databaseEngine?: string;
    extractionModel?: string;
    embeddingModel?: string;
    ocrRenderer?: string;
    ocrPageCap?: number;
    maxFileSizeMb?: number;
  }>({});
  const [refreshToken, setRefreshToken] = useState(0);
  const [notice, setNotice] = useState<{
    kind: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const notify = (kind: 'success' | 'error' | 'info', message: string) => {
    setNotice({ kind, message });
  };

  // Establish SPA history entry + bottom sentinel so browser Back/Forward navigate
  // cleanly within the workspace and Back at the initial screen never exits/blanks the app.
  useEffect(() => {
    const currentState = window.history.state as Partial<SpaHistoryState> | null;
    const init = initialRouteRef.current;
    const targetUrl = buildRouteUrl(init.page, init.docId);
    if (!currentState?.__invoicelens) {
      const sentinelState: SpaHistoryState = {
        __invoicelens: true,
        __sentinel: true,
        page: init.page,
        docId: init.docId,
      };
      const entryState: SpaHistoryState = {
        __invoicelens: true,
        page: init.page,
        docId: init.docId,
      };
      window.history.replaceState(sentinelState, '', targetUrl);
      window.history.pushState(entryState, '', targetUrl);
    }

    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as Partial<SpaHistoryState> | null;
      if (state?.__invoicelens && state.__sentinel) {
        const safePage = VALID_PAGES.has(state.page as NavPage) ? (state.page as NavPage) : 'dashboard';
        const safeDocId = state.docId ?? null;
        setActivePage(safePage);
        setSelectedDocId(safeDocId);
        // Step back onto the initial entry right above the sentinel without pushing a new state
        // so any existing Forward history stack (/documents, /extraction, ...) stays intact.
        window.history.forward();
        return;
      }

      if (state?.__invoicelens && state.page && VALID_PAGES.has(state.page)) {
        setActivePage(state.page);
        setSelectedDocId(state.docId ?? null);
        return;
      }

      const parsed = parseLocation();
      setActivePage(parsed.page);
      setSelectedDocId(parsed.docId);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateTo = useCallback(
    (page: NavPage, opts?: { docId?: string | null; replace?: boolean }) => {
      const nextDocId = opts && 'docId' in opts ? (opts.docId ?? null) : page === 'extraction' ? selectedDocId : null;
      const preservedDocId = page === 'extraction' ? (nextDocId ?? selectedDocId) : selectedDocId;
      setActivePage(page);
      if (opts && 'docId' in opts) {
        setSelectedDocId(nextDocId);
      }

      const urlDocId = page === 'extraction' ? (opts && 'docId' in opts ? nextDocId : preservedDocId) : null;
      const nextUrl = buildRouteUrl(page, urlDocId);
      const currState = window.history.state as Partial<SpaHistoryState> | null;
      const currentUrl = window.location.pathname + window.location.search;

      if (currState?.__invoicelens && !currState.__sentinel && currState.page === page && currentUrl === nextUrl) {
        return;
      }

      const nextState: SpaHistoryState = {
        __invoicelens: true,
        page,
        docId: urlDocId,
      };
      if (opts?.replace) {
        window.history.replaceState(nextState, '', nextUrl);
      } else {
        window.history.pushState(nextState, '', nextUrl);
      }
    },
    [selectedDocId]
  );

  useEffect(() => {
    const unsub = onUnauthorized(() => {
      setAuthRequiredLocked(true);
    });
    api
      .getSession()
      .then((sess) => {
        if (sess.auth_enforced && !sess.authenticated) {
          setAuthRequiredLocked(true);
        }
      })
      .catch(() => {
        // ignore startup session probe failure
      });
    return unsub;
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (authRequiredLocked) return;
    let active = true;
    api
      .getSettings()
      .then((res) => {
        if (!active) return;
        setRuntimeMeta({
          databaseEngine: res.capabilities.database_engine,
          extractionModel: res.capabilities.extraction_model,
          embeddingModel: res.capabilities.embedding_model,
          ocrRenderer: res.capabilities.ocr_renderer,
          ocrPageCap: res.capabilities.ocr_page_cap,
          maxFileSizeMb: res.settings.max_file_size_mb,
        });
      })
      .catch(() => {
        // Non-blocking metadata fetch; shell remains fully functional without it
      });
    return () => {
      active = false;
    };
  }, [refreshToken, authRequiredLocked]);

  const loadSummary = async () => {
    try {
      const data = await api.getDashboard();
      setSummary(data);
      setSummaryError(null);
      setAuthRequiredLocked(false);
      if (selectedDocId) {
        const hit = data.recent_documents.find((d) => d.id === selectedDocId);
        if (hit) setSelectedDocName(hit.original_name);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach server.';
      if (msg.toLowerCase().includes('authentication required')) {
        setAuthRequiredLocked(true);
        setSummaryError(null);
      } else {
        setSummaryError(msg);
      }
    } finally {
      setSummaryLoading(false);
    }
  };

  useEffect(() => {
    if (!authRequiredLocked) {
      void loadSummary();
    }
  }, [refreshToken, authRequiredLocked]);

  // Poll automatically while background jobs are queued or actively processing
  useEffect(() => {
    if (authRequiredLocked) return;
    const active = summary?.queued_or_processing_count ?? 0;
    if (active <= 0) return;
    const id = window.setInterval(() => {
      setRefreshToken((n) => n + 1);
    }, 2500);
    return () => window.clearInterval(id);
  }, [summary?.queued_or_processing_count, authRequiredLocked]);

  const openDocument = (docId: string) => {
    const known = summary?.recent_documents.find((d) => d.id === docId);
    setSelectedDocName(known?.original_name ?? null);
    navigateTo('extraction', { docId });
  };

  const handlePasscodeSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcodeInput.trim()) {
      setLoginError('Enter the workspace passcode.');
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await api.login(passcodeInput.trim(), actorNameInput.trim() || undefined);
      setAuthToken(res.token);
      setPasscodeInput('');
      setAuthRequiredLocked(false);
      setSummaryLoading(true);
      setSummaryError(null);
      setRefreshToken((n) => n + 1);
      notify('success', `Signed in as ${res.actor}.`);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoginBusy(false);
    }
  };

  const openIssuesCount =
    (summary?.open_validation_errors ?? 0) + (summary?.open_validation_warnings ?? 0);
  const activeJobsCount = summary?.queued_or_processing_count ?? 0;

  return (
    <div className="min-h-screen flex bg-[#F4F7F5] text-[#0F1C17]">
      <Sidebar
        activePage={activePage}
        onNavigate={(page) => navigateTo(page)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        totalDocuments={summary?.total_documents}
        openIssuesCount={openIssuesCount}
        activeJobsCount={activeJobsCount}
        runtimeInfo={{
          ...runtimeMeta,
          embeddedCount: summary?.embedded_document_count,
        }}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          activePage={activePage}
          activeDocumentName={selectedDocName}
          onOpenMobile={() => setMobileOpen(true)}
          onNavigate={(page) => navigateTo(page)}
        />

        <main className="flex-1 px-4 sm:px-6 py-5 max-w-[1680px] w-full mx-auto">
          {authRequiredLocked ? (
            <div className="max-w-md mx-auto mt-10 bg-white border border-[#DFE6E2] rounded-2xl p-6 shadow-sm">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-[#0F1C17]">Workspace Passcode Required</h1>
                  <p className="text-xs text-[#556860] mt-0.5">
                    Authentication is enforced on this InvoiceLens AI workspace. Sign in to load documents and exports.
                  </p>
                </div>
              </div>

              <form onSubmit={handlePasscodeSignIn} className="mt-5 space-y-3.5">
                <div>
                  <label htmlFor="auth-actor-name" className="block text-xs font-medium text-[#2F4039] mb-1">
                    Reviewer Name (optional)
                  </label>
                  <input
                    id="auth-actor-name"
                    type="text"
                    value={actorNameInput}
                    onChange={(e) => setActorNameInput(e.target.value)}
                    placeholder="e.g. Tariq Ahmed"
                    className="w-full px-3 py-2 text-sm border border-[#DFE6E2] rounded-lg focus:outline-none focus:border-[#059669]"
                  />
                </div>
                <div>
                  <label htmlFor="auth-passcode" className="block text-xs font-medium text-[#2F4039] mb-1">
                    Admin Passcode
                  </label>
                  <input
                    id="auth-passcode"
                    type="password"
                    required
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder="Enter ADMIN_PASSCODE"
                    className="w-full px-3 py-2 text-sm border border-[#DFE6E2] rounded-lg focus:outline-none focus:border-[#059669]"
                  />
                </div>

                {loginError && (
                  <p className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
                    {loginError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={loginBusy}
                  className="w-full h-10 px-4 text-sm font-semibold text-white bg-[#059669] hover:bg-[#047857] rounded-lg disabled:opacity-50"
                >
                  {loginBusy ? 'Signing in…' : 'Sign In & Unlock Workspace'}
                </button>
              </form>
            </div>
          ) : (
            <>
              {activePage === 'dashboard' && (
                <DashboardView
                  summary={summary}
                  loading={summaryLoading}
                  error={summaryError}
                  runtimeMeta={runtimeMeta}
                  onRefresh={() => setRefreshToken((n) => n + 1)}
                  onNavigate={(page) => navigateTo(page)}
                  onOpenDocument={openDocument}
                  onNotify={notify}
                />
              )}

              {activePage === 'upload' && (
                <UploadView
                  onUploaded={(msg) => {
                    notify('success', msg);
                    setRefreshToken((n) => n + 1);
                  }}
                  onError={(msg) => notify('error', msg)}
                  onNavigate={(page) => navigateTo(page)}
                  onOpenDocument={openDocument}
                />
              )}

              {activePage === 'documents' && (
                <DocumentsView
                  onOpenDocument={openDocument}
                  onNavigate={(page) => navigateTo(page)}
                  onNotify={(k, m) => {
                    notify(k, m);
                    setRefreshToken((n) => n + 1);
                  }}
                  refreshToken={refreshToken}
                />
              )}

              {activePage === 'queue' && (
                <QueueView
                  onOpenDocument={openDocument}
                  onNotify={(k, m) => {
                    notify(k, m);
                    setRefreshToken((n) => n + 1);
                  }}
                  refreshToken={refreshToken}
                />
              )}

              {activePage === 'extraction' && (
                <ExtractionView
                  selectedDocumentId={selectedDocId}
                  onSelectDocument={(id) => {
                    const known = summary?.recent_documents.find((d) => d.id === id);
                    setSelectedDocName(known?.original_name ?? null);
                    if (!selectedDocId) {
                      navigateTo('extraction', { docId: id, replace: true });
                    } else {
                      navigateTo('extraction', { docId: id });
                    }
                  }}
                  onNotify={(k, m) => {
                    notify(k, m);
                    setRefreshToken((n) => n + 1);
                  }}
                  refreshToken={refreshToken}
                />
              )}

              {activePage === 'validation' && (
                <ValidationView
                  onOpenDocument={openDocument}
                  onNotify={(k, m) => {
                    notify(k, m);
                    setRefreshToken((n) => n + 1);
                  }}
                  refreshToken={refreshToken}
                />
              )}

              {activePage === 'cross-verify' && (
                <CrossVerifyView
                  onOpenDocument={openDocument}
                  onNotify={notify}
                  refreshToken={refreshToken}
                />
              )}

              {activePage === 'search' && (
                <SearchView onOpenDocument={openDocument} onNotify={notify} />
              )}

              {activePage === 'history' && (
                <HistoryView
                  onOpenDocument={openDocument}
                  onNotify={notify}
                  refreshToken={refreshToken}
                />
              )}

              {activePage === 'settings' && <SettingsView onNotify={notify} />}
            </>
          )}
        </main>
      </div>

      <ToastNotice notice={notice} onDismiss={() => setNotice(null)} />
    </div>
  );
}
