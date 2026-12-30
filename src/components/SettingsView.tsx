import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Mail, RefreshCw, Save, Wifi, WifiOff } from 'lucide-react';
import { api } from '../api';
import { formatDateTime, formatDuration } from '../lib/format';
import type { EvaluationReport, ImapConfigPublic, SystemSettings } from '../lib/types';
import { EmptyState, PageHeader } from './ui';

interface SettingsViewProps {
  onNotify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

export function SettingsView({ onNotify }: SettingsViewProps) {
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [capabilities, setCapabilities] = useState<{
    gemini_configured: boolean;
    extraction_model: string;
    embedding_model: string;
    database_engine: string;
    auth_enforced: boolean;
    supported_formats: string[];
    ocr_renderer?: string;
    ocr_page_cap?: number;
    max_upload_files?: number;
    hard_max_file_size_mb?: number;
    large_pdf_strategy: string;
    queue_recovery?: string;
  } | null>(null);
  const [evaluation, setEvaluation] = useState<EvaluationReport | null>(null);
  const [saving, setSaving] = useState(false);

  // Email Ingestion (IMAP + Inbound Webhook) state — secrets are strictly write-only
  const [imapConfig, setImapConfig] = useState<ImapConfigPublic | null>(null);
  const [imapHost, setImapHost] = useState('');
  const [imapPort, setImapPort] = useState(993);
  const [imapTls, setImapTls] = useState(true);
  const [imapUsername, setImapUsername] = useState('');
  const [imapFolder, setImapFolder] = useState('INBOX');
  const [imapEnabled, setImapEnabled] = useState(false);
  const [imapPasswordInput, setImapPasswordInput] = useState('');
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [imapSaving, setImapSaving] = useState(false);
  const [imapTesting, setImapTesting] = useState(false);
  const [imapSyncing, setImapSyncing] = useState(false);

  const applyImapConfig = (cfg: ImapConfigPublic) => {
    setImapConfig(cfg);
    setImapHost(cfg.host);
    setImapPort(cfg.port);
    setImapTls(cfg.tls);
    setImapUsername(cfg.username);
    setImapFolder(cfg.folder);
    setImapEnabled(cfg.enabled);
  };

  useEffect(() => {
    void Promise.all([api.getSettings(), api.getEvaluationReport(), api.getImapConfig()]).then(
      ([sRes, eRes, iRes]) => {
        setSettings(sRes.settings);
        setCapabilities(sRes.capabilities);
        setEvaluation(eRes.report);
        applyImapConfig(iRes.config);
      }
    );
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await api.updateSettings(settings);
      setSettings(res.settings);
      onNotify('success', 'Pipeline settings saved.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveImap = async (e: React.FormEvent) => {
    e.preventDefault();
    setImapSaving(true);
    try {
      const res = await api.updateImapConfig({
        enabled: imapEnabled,
        host: imapHost.trim(),
        port: Number(imapPort) || 993,
        tls: imapTls,
        username: imapUsername.trim(),
        folder: imapFolder.trim() || 'INBOX',
        ...(imapPasswordInput ? { password: imapPasswordInput } : {}),
        ...(webhookSecretInput ? { webhook_secret: webhookSecretInput } : {}),
      });
      applyImapConfig(res.config);
      setImapPasswordInput('');
      setWebhookSecretInput('');
      onNotify('success', 'Email ingestion settings saved.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save IMAP settings.');
    } finally {
      setImapSaving(false);
    }
  };

  const handleClearSecret = async (which: 'password' | 'webhook_secret') => {
    try {
      const res = await api.updateImapConfig(
        which === 'password' ? { clear_password: true } : { clear_webhook_secret: true }
      );
      applyImapConfig(res.config);
      onNotify('info', which === 'password' ? 'Saved IMAP password cleared.' : 'Saved webhook secret cleared.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to clear secret.');
    }
  };

  const handleTestImap = async () => {
    setImapTesting(true);
    try {
      const res = await api.testImapConnection({
        host: imapHost.trim(),
        port: Number(imapPort) || 993,
        tls: imapTls,
        username: imapUsername.trim(),
        ...(imapPasswordInput ? { password: imapPasswordInput } : {}),
      });
      applyImapConfig(res.config);
      onNotify(
        res.result.connected ? 'success' : 'error',
        `${res.result.connected ? 'Connected' : 'Not connected'}: ${res.result.message}`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'IMAP test failed.');
    } finally {
      setImapTesting(false);
    }
  };

  const handleSyncImap = async () => {
    setImapSyncing(true);
    try {
      const res = await api.syncImapInbox();
      onNotify(
        'success',
        `Fetched ${res.messages_fetched} unseen email(s): ${res.accepted_count} attachment(s) queued, ${res.rejected_count} rejected.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'IMAP inbox poll failed.');
    } finally {
      setImapSyncing(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="System Settings"
        subtitle="Configure batching, financial validation tolerances, email ingestion (IMAP & webhook), and inspect actual measured evaluation benchmarks."
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSave}
          className="xl:col-span-7 bg-white border border-[#DFE6E2] rounded-xl overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-[#DFE6E2]">
            <h2 className="text-sm font-semibold text-[#0F1C17]">Pipeline Configuration</h2>
          </div>
          {!settings ? (
            <div className="p-8 text-sm text-[#64748B]">Loading settings…</div>
          ) : (
            <div className="p-5 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="s-max-size" className="block text-xs font-medium text-[#475569] mb-1">
                    Max Upload File Size (MB)
                  </label>
                  <input
                    id="s-max-size"
                    type="number"
                    min={1}
                    max={capabilities?.hard_max_file_size_mb ?? 500}
                    value={settings.max_file_size_mb}
                    onChange={(e) =>
                      setSettings({ ...settings, max_file_size_mb: Number(e.target.value) || 500 })
                    }
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                  />
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Allowed range: 1–{capabilities?.hard_max_file_size_mb ?? 500} MB · Live-synced with Upload page &amp; API enforcement
                  </p>
                </div>
                <div>
                  <label htmlFor="s-chunk" className="block text-xs font-medium text-[#475569] mb-1">
                    PDF Chunk Size (pages / LLM call)
                  </label>
                  <input
                    id="s-chunk"
                    type="number"
                    min={1}
                    max={20}
                    value={settings.pdf_chunk_pages}
                    onChange={(e) =>
                      setSettings({ ...settings, pdf_chunk_pages: Number(e.target.value) || 5 })
                    }
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                  />
                </div>
                <div>
                  <label htmlFor="s-conc" className="block text-xs font-medium text-[#475569] mb-1">
                    Background Worker Concurrency
                  </label>
                  <input
                    id="s-conc"
                    type="number"
                    min={1}
                    max={6}
                    value={settings.worker_concurrency}
                    onChange={(e) =>
                      setSettings({ ...settings, worker_concurrency: Number(e.target.value) || 2 })
                    }
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                  />
                </div>
                <div>
                  <label htmlFor="s-retry" className="block text-xs font-medium text-[#475569] mb-1">
                    Max Retries per Job
                  </label>
                  <input
                    id="s-retry"
                    type="number"
                    min={0}
                    max={5}
                    value={settings.max_retries}
                    onChange={(e) =>
                      setSettings({ ...settings, max_retries: Number(e.target.value) || 0 })
                    }
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                  />
                </div>
                <div>
                  <label htmlFor="s-conf" className="block text-xs font-medium text-[#475569] mb-1">
                    Manual Review Confidence Threshold (0.1–0.99)
                  </label>
                  <input
                    id="s-conf"
                    type="number"
                    step="0.01"
                    min={0.1}
                    max={0.99}
                    value={settings.confidence_threshold}
                    onChange={(e) =>
                      setSettings({ ...settings, confidence_threshold: Number(e.target.value) || 0.72 })
                    }
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                  />
                </div>
                <div>
                  <label htmlFor="s-tol" className="block text-xs font-medium text-[#475569] mb-1">
                    Numeric Tolerance (± rounding)
                  </label>
                  <input
                    id="s-tol"
                    type="number"
                    step="0.01"
                    min={0}
                    max={1}
                    value={settings.numeric_tolerance}
                    onChange={(e) =>
                      setSettings({ ...settings, numeric_tolerance: Number(e.target.value) })
                    }
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                  />
                </div>
              </div>

              <div className="pt-2 space-y-3 border-t border-[#DFE6E2]">
                <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.ocr_preprocess_enabled}
                    onChange={(e) =>
                      setSettings({ ...settings, ocr_preprocess_enabled: e.target.checked })
                    }
                    className="mt-1 rounded border-[#CBD5E1]"
                  />
                  <span>
                    <span className="font-medium text-[#0F1C17] block">
                      Enable image quality preprocessing
                    </span>
                    <span className="text-xs text-[#64748B]">
                      Applies EXIF rotation, grayscale contrast normalization, sharpening, and TIFF-to-PNG conversion prior to OCR.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.auto_embed_on_extract}
                    onChange={(e) =>
                      setSettings({ ...settings, auto_embed_on_extract: e.target.checked })
                    }
                    className="mt-1 rounded border-[#CBD5E1]"
                  />
                  <span>
                    <span className="font-medium text-[#0F1C17] block">
                      Generate semantic embeddings after extraction
                    </span>
                    <span className="text-xs text-[#64748B]">
                      Automatically calls Gemini Embedding API to keep hybrid semantic search up to date.
                    </span>
                  </span>
                </label>
              </div>

              <div className="pt-3 flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-60 rounded-lg"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Save Configuration
                </button>
              </div>
            </div>
          )}
        </form>

        <aside className="xl:col-span-5 bg-white border border-[#DFE6E2] rounded-xl p-5">
          <h2 className="text-sm font-semibold text-[#0F1C17]">Runtime Architecture</h2>
          {capabilities ? (
            <dl className="mt-4 divide-y divide-[#DFE6E2] text-xs">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#64748B]">AI Extraction Model</dt>
                <dd className="font-mono text-[#0F1C17]">{capabilities.extraction_model}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#64748B]">Embedding Model</dt>
                <dd className="font-mono text-[#0F1C17]">{capabilities.embedding_model}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#64748B]">Server AI Credentials</dt>
                <dd className="font-medium text-[#0F1C17]">
                  {capabilities.gemini_configured ? 'Configured (server-side)' : 'Not set'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#64748B]">Database Engine</dt>
                <dd className="text-[#0F1C17] text-right">{capabilities.database_engine}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#64748B]">Role-Based Auth</dt>
                <dd className="text-[#0F1C17]">
                  {capabilities.auth_enforced ? 'Enforced' : 'Open preview mode'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#64748B]">Supported Formats</dt>
                <dd className="font-mono text-[#0F1C17] text-right">
                  {capabilities.supported_formats.join(', ')}
                </dd>
              </div>
              {capabilities.ocr_renderer && (
                <div className="py-2.5">
                  <dt className="text-[#64748B]">Scanned PDF OCR Path</dt>
                  <dd className="text-[#0F1C17] mt-1 font-mono text-[11px]">
                    {capabilities.ocr_renderer}
                    {capabilities.ocr_page_cap ? ` (up to ${capabilities.ocr_page_cap} pages/job, 15-page batches)` : ''}
                  </dd>
                </div>
              )}
              <div className="py-2.5">
                <dt className="text-[#64748B]">Large PDF Strategy</dt>
                <dd className="text-[#0F1C17] mt-1">{capabilities.large_pdf_strategy}</dd>
              </div>
              {capabilities.queue_recovery && (
                <div className="py-2.5">
                  <dt className="text-[#64748B]">Job Queue Recovery</dt>
                  <dd className="text-[#0F1C17] mt-1">{capabilities.queue_recovery}</dd>
                </div>
              )}
              <div className="py-2.5">
                <dt className="text-[#64748B]">Known Limits &amp; Disclosures</dt>
                <dd className="text-[#475569] mt-1 space-y-1.5 leading-relaxed">
                  <p>
                    Scanned-PDF OCR processes up to{' '}
                    <span className="font-medium text-[#0F1C17]">
                      {capabilities.ocr_page_cap ?? 1000} pages/job
                    </span>{' '}
                    in sequential 15-page batches (pages beyond that noted; large jobs take longer/use more quota). Encrypted PDFs are rejected with no password-unlock flow.
                  </p>
                  <p>
                    OCR, extraction, and semantic embeddings depend on server-side Gemini API quota, latency, and cost.
                  </p>
                  <p>
                    Uses SQLite (WAL) + in-process restart-recovered queue for single-node portability; high-scale
                    production deployments should migrate to PostgreSQL/pgvector + Redis/Celery (see{' '}
                    <span className="font-mono text-[11px]">docs/DATABASE_SCHEMA.sql</span>).
                  </p>
                </dd>
              </div>
            </dl>
          ) : (
            <p className="mt-4 text-xs text-[#64748B]">Loading capabilities…</p>
          )}
        </aside>
      </div>

      {/* Email Ingestion (IMAP & Inbound Webhook) */}
      <section className="bg-white border border-[#DFE6E2] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#DFE6E2] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Mail className="w-4 h-4 text-[#059669]" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[#0F1C17]">Email Ingestion (IMAP &amp; Inbound Webhook)</h2>
              <p className="text-xs text-[#556860]">
                Configure an IMAP mailbox or push RFC-2822 / JSON payloads to <code className="font-mono">/api/email/inbound</code>. Credentials are write-only and never returned by API reads.
              </p>
            </div>
          </div>
          {imapConfig && (
            <div className="flex items-center gap-2 text-xs font-mono">
              {imapConfig.last_test_status === 'connected' ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ECFDF5] text-[#047857] border border-[#BFE8D5] font-semibold">
                  <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
                  Connected
                </span>
              ) : imapConfig.last_test_status === 'not_connected' ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA] font-semibold">
                  <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
                  Not connected
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F4F7F5] text-[#556860] border border-[#DFE6E2]">
                  Untested
                </span>
              )}
            </div>
          )}
        </div>

        <form onSubmit={handleSaveImap} className="p-5 grid grid-cols-1 xl:grid-cols-12 gap-6">
          <div className="xl:col-span-7 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="imap-host" className="block text-xs font-medium text-[#475569] mb-1">
                  IMAP Server Host
                </label>
                <input
                  id="imap-host"
                  type="text"
                  value={imapHost}
                  onChange={(e) => setImapHost(e.target.value)}
                  placeholder="imap.example.com"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                />
              </div>
              <div>
                <label htmlFor="imap-port" className="block text-xs font-medium text-[#475569] mb-1">
                  Port
                </label>
                <input
                  id="imap-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={imapPort}
                  onChange={(e) => setImapPort(Number(e.target.value) || 993)}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="imap-user" className="block text-xs font-medium text-[#475569] mb-1">
                  IMAP Username
                </label>
                <input
                  id="imap-user"
                  type="text"
                  value={imapUsername}
                  onChange={(e) => setImapUsername(e.target.value)}
                  placeholder="invoices@example.com"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                />
              </div>
              <div>
                <label htmlFor="imap-pass" className="block text-xs font-medium text-[#475569] mb-1">
                  IMAP Password (Write-Only)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="imap-pass"
                    type="password"
                    autoComplete="new-password"
                    value={imapPasswordInput}
                    onChange={(e) => setImapPasswordInput(e.target.value)}
                    placeholder={
                      imapConfig?.password_configured ? 'Saved server-side (enter to replace)' : 'Enter password'
                    }
                    className="w-full px-3 py-2 text-xs border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                  />
                  {imapConfig?.password_configured && (
                    <button
                      type="button"
                      onClick={() => void handleClearSecret('password')}
                      className="px-2.5 py-2 text-[11px] font-medium text-[#B91C1C] border border-[#FECACA] rounded-lg hover:bg-[#FEF2F2] shrink-0"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
              <div>
                <label htmlFor="imap-folder" className="block text-xs font-medium text-[#475569] mb-1">
                  Mailbox Folder
                </label>
                <input
                  id="imap-folder"
                  type="text"
                  value={imapFolder}
                  onChange={(e) => setImapFolder(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-[#DFE6E2] rounded-lg bg-[#F8FAF9]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4 pb-2">
                <label className="inline-flex items-center gap-2 text-xs text-[#0F1C17] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={imapTls}
                    onChange={(e) => setImapTls(e.target.checked)}
                    className="rounded border-[#CBD5E1]"
                  />
                  Use Implicit TLS
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-[#0F1C17] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={imapEnabled}
                    onChange={(e) => setImapEnabled(e.target.checked)}
                    className="rounded border-[#CBD5E1]"
                  />
                  Enable IMAP Sync
                </label>
              </div>
            </div>

            {imapConfig?.last_test_message && (
              <div
                className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                  imapConfig.last_test_status === 'connected'
                    ? 'bg-[#ECFDF5] border-[#BFE8D5] text-[#065F46]'
                    : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                }`}
              >
                <strong>
                  {imapConfig.last_test_status === 'connected' ? 'Connected:' : 'Not connected:'}
                </strong>{' '}
                {imapConfig.last_test_message}
                {imapConfig.last_tested_at && (
                  <span className="ml-2 font-mono text-[11px] opacity-80">
                    ({formatDateTime(imapConfig.last_tested_at)})
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={imapSaving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-60 rounded-lg"
              >
                {imapSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                Save IMAP Config
              </button>
              <button
                type="button"
                disabled={imapTesting}
                onClick={() => void handleTestImap()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#2F4039] bg-white hover:bg-[#ECFDF5] border border-[#DFE6E2] rounded-lg"
              >
                {imapTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5 text-[#059669]" />}
                Test Connection
              </button>
              <button
                type="button"
                disabled={imapSyncing}
                onClick={() => void handleSyncImap()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#2F4039] bg-white hover:bg-[#ECFDF5] border border-[#DFE6E2] rounded-lg"
              >
                {imapSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Poll Inbox Now
              </button>
            </div>
          </div>

          <div className="xl:col-span-5 bg-[#F8FAF9] border border-[#DFE6E2] rounded-xl p-4 space-y-3 text-xs">
            <h3 className="font-semibold text-[#0F1C17]">Inbound Email Webhook</h3>
            <p className="text-[#556860] leading-relaxed">
              Forward raw RFC-2822 emails (<code className="font-mono">Content-Type: message/rfc822</code>) or JSON payloads containing <code className="font-mono">raw_eml_base64</code> or <code className="font-mono">attachments[]</code> to:
            </p>
            <code className="block font-mono text-[11px] bg-white border border-[#DFE6E2] rounded-lg px-3 py-2 text-[#065F46]">
              POST /api/email/inbound
            </code>
            <div>
              <label htmlFor="webhook-secret" className="block font-medium text-[#475569] mb-1">
                Webhook Secret (<code className="font-mono">x-webhook-secret</code>, Write-Only)
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="webhook-secret"
                  type="password"
                  autoComplete="new-password"
                  value={webhookSecretInput}
                  onChange={(e) => setWebhookSecretInput(e.target.value)}
                  placeholder={
                    imapConfig?.webhook_secret_configured
                      ? 'Configured server-side (enter to rotate)'
                      : 'Optional shared webhook secret'
                  }
                  className="w-full px-3 py-2 text-xs bg-white border border-[#DFE6E2] rounded-lg"
                />
                {imapConfig?.webhook_secret_configured && (
                  <button
                    type="button"
                    onClick={() => void handleClearSecret('webhook_secret')}
                    className="px-2.5 py-2 text-[11px] font-medium text-[#B91C1C] bg-white border border-[#FECACA] rounded-lg hover:bg-[#FEF2F2] shrink-0"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <p className="text-[11px] text-[#64748B]">
              Note: Direct IMAP uses Node TLS/TCP sockets (password auth only; OAuth2 XOAUTH2 is not configured here). For passwordless or Google/M365 workspaces, upload <code className="font-mono">.eml</code> files or forward via the webhook above.
            </p>
          </div>
        </form>
      </section>

      {/* Actual Measured Evaluation Report */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Measured Evaluation Report</h2>
            <p className="text-xs text-[#64748B]">
              Actual results produced by the automated evaluation harness (never fabricated).
            </p>
          </div>
          {evaluation && (
            <span className="text-xs font-mono text-[#64748B] tabular-nums">
              Generated {formatDateTime(evaluation.generated_at)}
            </span>
          )}
        </div>

        {!evaluation ? (
          <EmptyState
            title="Evaluation report not generated yet"
            description="Run scripts/evaluate.ts to execute real format parsing, 1,000-page PDF stress testing, OCR, Gemini extraction accuracy checks, and validation suites."
          />
        ) : (
          <div className="p-5 space-y-6">
            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 text-xs text-[#475569] leading-relaxed">
              <span className="font-semibold text-[#0F172A]">Scope disclaimer:</span> These metrics come from a
              small synthetic fixture set (12 generated files, 16 checked fields across 1 digital + 1 scanned PDF)
              and should not be read as a real-world production accuracy guarantee on noisy scans, handwriting, or
              diverse multi-language invoices. The Sharp image-quality metric is a sharpness heuristic and can score
              clean sparse white-background pages low (e.g., 25%) even when Gemini OCR confidence is high.
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#E2E8F0] rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
              <div className="p-4">
                <p className="text-xs text-[#64748B]">Success Rate</p>
                <p className="mt-1 font-mono text-xl font-semibold text-[#0F172A] tabular-nums">
                  {evaluation.summary.success_rate_pct.toFixed(1)}%
                </p>
                <p className="text-[11px] text-[#64748B] tabular-nums">
                  {evaluation.summary.passed_fixtures}/{evaluation.summary.total_fixtures} fixtures
                </p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#64748B]">Extraction Accuracy</p>
                <p className="mt-1 font-mono text-xl font-semibold text-[#0F172A] tabular-nums">
                  {evaluation.summary.field_extraction_accuracy_pct !== null
                    ? `${evaluation.summary.field_extraction_accuracy_pct.toFixed(1)}%`
                    : '—'}
                </p>
                <p className="text-[11px] text-[#64748B]">Exact field match</p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#64748B]">1,000-Page PDF Throughput</p>
                <p className="mt-1 font-mono text-xl font-semibold text-[#0F172A] tabular-nums">
                  {evaluation.summary.large_pdf_pages_per_sec.toFixed(1)} p/s
                </p>
                <p className="text-[11px] text-[#64748B] tabular-nums">
                  {evaluation.summary.large_pdf_pages} pages in {formatDuration(evaluation.summary.large_pdf_time_ms)}
                </p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#64748B]">Peak Memory (1,000p PDF)</p>
                <p className="mt-1 font-mono text-xl font-semibold text-[#0F172A] tabular-nums">
                  {evaluation.summary.large_pdf_peak_rss_mb.toFixed(0)} MB
                </p>
                <p className="text-[11px] text-[#64748B] tabular-nums">
                  Avg latency {formatDuration(evaluation.summary.avg_processing_ms)}
                </p>
              </div>
            </div>

            <div className="overflow-x-auto data-scroll border border-[#E2E8F0] rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                    <th className="px-4 py-2 font-medium">Fixture</th>
                    <th className="px-4 py-2 font-medium">Format</th>
                    <th className="px-4 py-2 font-medium">Expected</th>
                    <th className="px-4 py-2 font-medium">Actual</th>
                    <th className="px-4 py-2 font-medium text-right">Time</th>
                    <th className="px-4 py-2 font-medium text-right">Pages/Sheets</th>
                    <th className="px-4 py-2 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {evaluation.format_results.map((r) => (
                    <tr key={r.fixture}>
                      <td className="px-4 py-2.5 font-mono text-[#0F172A]">{r.fixture}</td>
                      <td className="px-4 py-2.5 uppercase font-mono text-[#475569]">{r.format}</td>
                      <td className="px-4 py-2.5 text-[#64748B]">{r.expected_outcome}</td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex items-center gap-1 font-medium text-[#15803D]">
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          {r.actual_outcome}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-right whitespace-nowrap">
                        {formatDuration(r.processing_ms)}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-right">{r.pages_or_sheets}</td>
                      <td className="px-4 py-2.5 text-[#64748B]">{r.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {evaluation.ocr_accuracy && evaluation.ocr_accuracy.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-[#0F172A] mb-2">
                  Measured OCR Accuracy (Scanned PDF &amp; Image Fixtures)
                </h3>
                <div className="overflow-x-auto data-scroll border border-[#E2E8F0] rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                        <th className="px-4 py-2 font-medium">Fixture</th>
                        <th className="px-4 py-2 font-medium">Engine</th>
                        <th className="px-4 py-2 font-medium text-right">OCR Chars</th>
                        <th className="px-4 py-2 font-medium text-right">Keyword Recall</th>
                        <th className="px-4 py-2 font-medium text-right">Field Exact Match</th>
                        <th className="px-4 py-2 font-medium text-right">Time</th>
                        <th className="px-4 py-2 font-medium">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {evaluation.ocr_accuracy.map((o) => (
                        <tr key={o.fixture}>
                          <td className="px-4 py-2.5 font-mono text-[#0F172A]">{o.fixture}</td>
                          <td className="px-4 py-2.5 font-mono text-[#475569]">{o.engine}</td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-right">{o.ocr_chars}</td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                            {o.keyword_recall_pct.toFixed(1)}%
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                            {o.field_exact_match_pct !== null
                              ? `${o.field_exact_match_pct.toFixed(1)}%`
                              : '—'}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-right whitespace-nowrap">
                            {formatDuration(o.processing_ms)}
                          </td>
                          <td className="px-4 py-2.5 text-[#64748B]">{o.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
