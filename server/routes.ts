import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import {
  addApprovalHistory,
  addAuditLog,
  addCorrectionHistory,
  deleteDocument,
  getDashboardSummary,
  getDb,
  getDocumentById,
  getDocumentPages,
  getExportLogById,
  getExtractionByDocumentId,
  getImapConfigRaw,
  getSettings,
  insertCrossVerification,
  insertDocument,
  insertExportLog,
  listApprovalHistory,
  listAuditLogs,
  listCorrectionHistory,
  listCrossVerifications,
  listDocumentEmbeddings,
  listDocuments,
  listExportLogs,
  listProcessingJobs,
  listValidationIssues,
  resolveValidationIssue,
  saveImapConfig,
  saveSettings,
  toPublicImapConfig,
  transitionDocumentApproval,
  updateDocument,
  updateImapTestResult,
  upsertExtractionResult,
} from './db';
import {
  generateStoredFilename,
  getDataDir,
  getUploadsDir,
  inspectUploadedFile,
  isMimeConsistentWithType,
  resolveSafeUploadPath,
  sanitizeDisplayFilename,
} from './fileSecurity';
import {
  cosineSimilarity,
  GEMINI_EMBEDDING_MODEL,
  GEMINI_EXTRACTION_MODEL,
  generateEmbedding,
  isGeminiConfigured,
} from './gemini';
import { fetchUnseenImapMessages, testImapConnection } from './imapClient';
import { getGhostscriptVersion, isGhostscriptAvailable, renderPdfPageToPng } from './parsers';
import {
  generateAndStoreDocumentEmbedding,
  MAX_SCANNED_OCR_PAGES_PER_JOB,
  SCANNED_OCR_BATCH_SIZE,
  NON_RETRYABLE_ERROR_CODES,
  revalidateDocumentById,
} from './pipeline';
import { enqueueDocumentJob, getQueueStats } from './queue';
import { isAuthEnforced, requireRole, signSessionToken, verifyPasscode } from './auth';
import { buildAccountingExportPayload, type AccountingExportDoc } from '../src/lib/accountingExports';
import {
  compareInvoicesAgainstSpreadsheet,
  comparePdfInvoices,
  compareThreeWayDocuments,
} from '../src/lib/crossVerify';
import { parseEmlBuffer } from '../src/lib/emailParser';
import {
  LineItemSchema,
  type DocumentRecord,
  type EvaluationReport,
  type SearchResultItem,
  type UserRole,
} from '../src/lib/types';

export const apiRouter = Router();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, getUploadsDir());
  },
  filename: (_req, file, cb) => {
    cb(null, generateStoredFilename(file.originalname));
  },
});

export const HARD_MAX_FILE_SIZE_MB = 150;
export const MAX_UPLOAD_FILES_PER_BATCH = 25;

const upload = multer({
  storage,
  limits: {
    fileSize: HARD_MAX_FILE_SIZE_MB * 1024 * 1024, // hard safety ceiling; finer per-file check uses SystemSettings.max_file_size_mb
    files: MAX_UPLOAD_FILES_PER_BATCH,
  },
});

function getActor(req: Request): { actor: string; role: 'admin' | 'analyst' | 'viewer' } {
  return {
    actor: req.authContext?.actor ?? 'Workspace Reviewer',
    role: req.authContext?.role ?? 'admin',
  };
}

function handleError(res: Response, err: unknown, fallback = 'Request failed.'): void {
  const msg = err instanceof Error ? err.message : fallback;
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: 'Invalid request payload.', details: err.flatten() });
    return;
  }
  res.status(500).json({ error: msg });
}

// Health & Auth
apiRouter.get('/health', (_req, res) => {
  res.json({
    ok: true,
    gemini_configured: isGeminiConfigured(),
    extraction_model: GEMINI_EXTRACTION_MODEL,
    embedding_model: GEMINI_EMBEDDING_MODEL,
    ocr_renderer: isGhostscriptAvailable() ? 'ghostscript' : 'pdflib-fallback',
    ghostscript_version: getGhostscriptVersion(),
    auth_enforced: isAuthEnforced(),
    queue: getQueueStats(),
  });
});

apiRouter.get('/auth/session', (req, res) => {
  res.json({
    auth_enforced: isAuthEnforced(),
    actor: req.authContext?.actor ?? 'Workspace Reviewer',
    role: req.authContext?.role ?? 'admin',
    authenticated: req.authContext?.authenticated ?? true,
  });
});

apiRouter.post('/auth/login', (req, res) => {
  const parsed = z
    .object({
      passcode: z.string().min(1),
      name: z.string().min(1).max(80).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Passcode is required.' });
    return;
  }
  if (!verifyPasscode(parsed.data.passcode)) {
    res.status(401).json({ error: 'Invalid passcode.' });
    return;
  }
  const actor = parsed.data.name?.trim() || 'Admin';
  const token = signSessionToken(actor, 'admin');
  addAuditLog('auth.login', 'session', null, actor, 'admin', {});
  res.json({ token, actor, role: 'admin' });
});

// Dashboard Summary
apiRouter.get('/dashboard', requireRole('admin', 'analyst', 'viewer'), (_req, res) => {
  try {
    res.json(getDashboardSummary());
  } catch (err) {
    handleError(res, err);
  }
});

type UploadResultEntry = {
  document: DocumentRecord | null;
  job_id: string | null;
  accepted: boolean;
};

function importRawEmailBuffer(opts: {
  emlBuffer: Buffer;
  storedFilenameForError: string;
  displayName: string;
  sourceType: 'eml_upload' | 'imap' | 'webhook';
  actor: string;
  role: UserRole;
  maxBytes: number;
}): {
  results: UploadResultEntry[];
  expandedCount: number;
  subject: string | null;
  from: string | null;
} {
  try {
    const parsed = parseEmlBuffer(opts.emlBuffer);
    const emailMeta = {
      subject: parsed.subject,
      from: parsed.from,
      date: parsed.date,
      message_id: parsed.messageId,
      source_type: opts.sourceType,
    };

    if (parsed.attachments.length === 0) {
      const reason =
        parsed.unsupportedAttachments.length > 0
          ? `Email contained unsupported attachment(s) (${parsed.unsupportedAttachments.join(', ')}) and no supported invoice files.`
          : 'Email message contained no supported invoice attachments (PDF, JPG, PNG, TIFF, XLSX, XLS, CSV).';
      const failedDoc = insertDocument({
        filename: opts.storedFilenameForError,
        original_name: opts.displayName,
        file_type: 'eml',
        mime_type: 'message/rfc822',
        file_size: opts.emlBuffer.length,
        sha256: 'email-no-attachments',
        status: 'failed',
        error_code: 'EMAIL_NO_ATTACHMENTS',
        error_message: reason,
        uploaded_by: opts.actor,
        source_email_metadata: emailMeta,
      });
      addAuditLog('email.rejected', 'document', failedDoc.id, opts.actor, opts.role, {
        filename: opts.displayName,
        subject: parsed.subject,
        reason,
      });
      return {
        results: [{ document: failedDoc, job_id: null, accepted: false }],
        expandedCount: 0,
        subject: parsed.subject,
        from: parsed.from,
      };
    }

    const entries: UploadResultEntry[] = [];
    for (const att of parsed.attachments) {
      const storedName = generateStoredFilename(att.filename);
      const attPath = resolveSafeUploadPath(storedName);
      fs.writeFileSync(attPath, att.content);
      const attDisplayName = sanitizeDisplayFilename(att.filename);
      const insp = inspectUploadedFile(attPath, attDisplayName, opts.maxBytes);

      const doc = insertDocument({
        filename: storedName,
        original_name: attDisplayName,
        file_type: insp.fileType,
        mime_type: insp.mimeType,
        file_size: att.content.length,
        sha256: insp.sha256,
        status: insp.valid ? 'uploaded' : 'failed',
        error_code: insp.errorCode,
        error_message: insp.errorMessage,
        uploaded_by: opts.actor,
        source_email_metadata: emailMeta,
      });

      if (!insp.valid) {
        addAuditLog('document.rejected', 'document', doc.id, opts.actor, opts.role, {
          filename: attDisplayName,
          source_email: opts.displayName,
          error_code: insp.errorCode,
        });
        entries.push({ document: doc, job_id: null, accepted: false });
        continue;
      }

      const job = enqueueDocumentJob(doc.id, opts.actor, opts.role);
      addAuditLog('email.attachment_imported', 'document', doc.id, opts.actor, opts.role, {
        filename: attDisplayName,
        source_type: opts.sourceType,
        subject: parsed.subject,
        from: parsed.from,
        job_id: job.id,
      });
      entries.push({ document: getDocumentById(doc.id), job_id: job.id, accepted: true });
    }

    return {
      results: entries,
      expandedCount: entries.length,
      subject: parsed.subject,
      from: parsed.from,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to parse .eml email message.';
    const failedDoc = insertDocument({
      filename: opts.storedFilenameForError,
      original_name: opts.displayName,
      file_type: 'eml',
      mime_type: 'message/rfc822',
      file_size: opts.emlBuffer.length,
      sha256: 'corrupted-eml',
      status: 'failed',
      error_code: 'CORRUPTED_EML',
      error_message: msg,
      uploaded_by: opts.actor,
      source_email_metadata: { source_type: opts.sourceType },
    });
    return {
      results: [{ document: failedDoc, job_id: null, accepted: false }],
      expandedCount: 0,
      subject: null,
      from: null,
    };
  }
}

// Documents List & Batch Upload
apiRouter.get('/documents', requireRole('admin', 'analyst', 'viewer'), (req, res) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const fileType = typeof req.query.file_type === 'string' ? req.query.file_type : undefined;
    const approvalStatus =
      typeof req.query.approval_status === 'string' ? req.query.approval_status : undefined;
    const docCategory =
      typeof req.query.doc_category === 'string' ? req.query.doc_category : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const sortBy = typeof req.query.sort_by === 'string' ? req.query.sort_by : 'created_at';
    const sortDir = req.query.sort_dir === 'asc' ? 'asc' : 'desc';
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);

    const allowedSorts = new Set(['created_at', 'original_name', 'total', 'status', 'file_size']);
    const safeSort = allowedSorts.has(sortBy)
      ? (sortBy as 'created_at' | 'original_name' | 'total' | 'status' | 'file_size')
      : 'created_at';

    res.json(
      listDocuments({
        status,
        fileType,
        approvalStatus,
        docCategory,
        search,
        sortBy: safeSort,
        sortDir,
        limit: Number.isFinite(limit) ? limit : 50,
        offset: Number.isFinite(offset) ? offset : 0,
      })
    );
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post(
  '/documents/upload',
  requireRole('admin', 'analyst'),
  upload.array('files', MAX_UPLOAD_FILES_PER_BATCH),
  (req, res) => {
  try {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) {
      res.status(400).json({ error: 'No files were uploaded. Attach one or more files under the "files" field.' });
      return;
    }

    const { actor, role } = getActor(req);
    const settings = getSettings();
    const maxBytes = settings.max_file_size_mb * 1024 * 1024;
    const created: UploadResultEntry[] = [];

    for (const file of files) {
      const displayName = sanitizeDisplayFilename(file.originalname);
      const inspection = inspectUploadedFile(file.path, displayName, maxBytes);

      if (inspection.valid && inspection.fileType === 'eml') {
        const emlBuf = fs.readFileSync(file.path);
        const imported = importRawEmailBuffer({
          emlBuffer: emlBuf,
          storedFilenameForError: path.basename(file.path),
          displayName,
          sourceType: 'eml_upload',
          actor,
          role,
          maxBytes,
        });
        created.push(...imported.results);
        if (imported.expandedCount > 0) {
          try {
            if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
          } catch {
            // ignore cleanup of expanded wrapper eml
          }
        }
        continue;
      }

      const mimeConsistent = inspection.valid
        ? isMimeConsistentWithType(inspection.fileType, file.mimetype)
        : true;

      const doc = insertDocument({
        filename: path.basename(file.path),
        original_name: displayName,
        file_type: inspection.fileType,
        mime_type: inspection.mimeType,
        file_size: file.size,
        sha256: inspection.sha256,
        status: inspection.valid ? 'uploaded' : 'failed',
        error_code: inspection.errorCode,
        error_message: inspection.errorMessage,
        uploaded_by: actor,
      });

      if (!inspection.valid) {
        addAuditLog('document.rejected', 'document', doc.id, actor, role, {
          filename: displayName,
          error_code: inspection.errorCode,
          reason: inspection.errorMessage,
        });
        created.push({ document: doc, job_id: null, accepted: false });
        continue;
      }

      const job = enqueueDocumentJob(doc.id, actor, role);
      addAuditLog('document.uploaded', 'document', doc.id, actor, role, {
        filename: displayName,
        file_type: inspection.fileType,
        declared_mime: file.mimetype || null,
        mime_mismatch_warning: !mimeConsistent,
        file_size: file.size,
        job_id: job.id,
      });
      created.push({ document: getDocumentById(doc.id), job_id: job.id, accepted: true });
    }

    res.status(201).json({
      uploaded_count: created.length,
      accepted_count: created.filter((c) => c.accepted).length,
      rejected_count: created.filter((c) => !c.accepted).length,
      results: created,
    });
  } catch (err) {
    handleError(res, err, 'Failed to process uploaded files.');
  }
});

// Single Document Details
apiRouter.get('/documents/:id', requireRole('admin', 'analyst', 'viewer'), (req, res) => {
  try {
    const id = String(req.params.id);
    const doc = getDocumentById(id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const extraction = getExtractionByDocumentId(doc.id);
    const validationIssues = listValidationIssues({ documentId: doc.id, resolved: 'all' });
    const corrections = listCorrectionHistory(doc.id, 50);
    const approvalHistory = listApprovalHistory(doc.id, 50);
    const jobs = listProcessingJobs('all', 50).filter((j) => j.document_id === doc.id);

    res.json({
      document: doc,
      extraction,
      validation_issues: validationIssues,
      corrections,
      approval_history: approvalHistory,
      jobs,
    });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get('/documents/:id/pages', requireRole('admin', 'analyst', 'viewer'), (req, res) => {
  try {
    const doc = getDocumentById(String(req.params.id));
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const limit = Number(req.query.limit ?? 15);
    const offset = Number(req.query.offset ?? 0);
    res.json(getDocumentPages(doc.id, Number.isFinite(limit) ? limit : 15, Number.isFinite(offset) ? offset : 0));
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get('/documents/:id/preview', requireRole('admin', 'analyst', 'viewer'), async (req, res) => {
  try {
    const doc = getDocumentById(String(req.params.id));
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (doc.status === 'failed' && doc.error_code) {
      res.status(422).json({ error: doc.error_message || 'Document preview unavailable for failed file.' });
      return;
    }
    const safePath = resolveSafeUploadPath(doc.filename);
    if (!fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Stored source file is unavailable.' });
      return;
    }

    if (doc.file_type === 'jpg' || doc.file_type === 'png' || doc.file_type === 'tiff') {
      const pngBuffer = await sharp(safePath).rotate().png().toBuffer();
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=120');
      res.send(pngBuffer);
      return;
    }

    if (doc.file_type === 'pdf') {
      const pageNum = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
      if (doc.page_count > 0 && pageNum > doc.page_count) {
        res.status(400).json({ error: `Requested page ${pageNum} exceeds document page count (${doc.page_count}).` });
        return;
      }
      if (!isGhostscriptAvailable()) {
        res.status(422).json({ error: 'PDF raster preview requires Ghostscript on the server.' });
        return;
      }
      const pngBuffer = await renderPdfPageToPng(safePath, pageNum, 144);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=120');
      res.send(pngBuffer);
      return;
    }

    res.status(422).json({ error: 'Visual page preview is only supported for PDF and image documents.' });
  } catch (err) {
    handleError(res, err, 'Failed to render document preview.');
  }
});

apiRouter.get('/documents/:id/download', requireRole('admin', 'analyst', 'viewer'), (req, res) => {
  try {
    const doc = getDocumentById(String(req.params.id));
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const safePath = resolveSafeUploadPath(doc.filename);
    if (!fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Stored source file is unavailable.' });
      return;
    }
    res.download(safePath, doc.original_name);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.patch('/documents/:id/category', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const id = String(req.params.id);
    const doc = getDocumentById(id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const body = z
      .object({
        doc_category: z.enum(['invoice', 'purchase_order', 'delivery_note', 'spreadsheet', 'other']),
      })
      .parse(req.body);
    const { actor, role } = getActor(req);
    updateDocument(id, { doc_category: body.doc_category });
    addAuditLog('document.category_updated', 'document', id, actor, role, {
      filename: doc.original_name,
      from_category: doc.doc_category,
      to_category: body.doc_category,
    });
    res.json({ document: getDocumentById(id) });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post('/documents/:id/approval', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const id = String(req.params.id);
    const body = z
      .object({
        action: z.enum(['submit', 'approve', 'reject', 'request_changes']),
        comment: z.string().max(500).optional(),
      })
      .parse(req.body);

    const existing = getDocumentById(id);
    if (!existing) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (existing.status === 'failed') {
      res.status(422).json({ error: 'Failed or corrupted documents cannot enter the approval workflow.' });
      return;
    }

    const { actor, role } = getActor(req);
    const transitioned = transitionDocumentApproval({
      documentId: id,
      action: body.action,
      actor,
      role,
      comment: body.comment,
    });

    res.json({
      document: transitioned.document,
      history: transitioned.history,
      approval_history: listApprovalHistory(id, 50),
    });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.patch('/documents/:id/payment', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const id = String(req.params.id);
    const doc = getDocumentById(id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const body = z
      .object({
        action: z.enum(['mark_paid', 'mark_unpaid', 'snooze']),
        snoozed_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .parse(req.body);

    const { actor, role } = getActor(req);
    if (body.action === 'mark_paid') {
      updateDocument(id, {
        payment_status: 'paid',
        paid_at: new Date().toISOString(),
        snoozed_until: null,
      });
    } else if (body.action === 'mark_unpaid') {
      updateDocument(id, {
        payment_status: 'unpaid',
        paid_at: null,
      });
    } else {
      const target =
        body.snoozed_until ??
        new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      updateDocument(id, {
        snoozed_until: target,
      });
    }

    addAuditLog(`payment.${body.action}`, 'document', id, actor, role, {
      filename: doc.original_name,
      snoozed_until: body.snoozed_until ?? null,
    });

    res.json({
      document: getDocumentById(id),
      ap_summary: getDashboardSummary().ap_summary,
    });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.delete('/documents/:id', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const id = String(req.params.id);
    const { actor, role } = getActor(req);
    const deleted = deleteDocument(id);
    if (!deleted) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    try {
      const safePath = resolveSafeUploadPath(deleted.filename);
      if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
    } catch {
      // Ignore file removal error after DB delete
    }
    addAuditLog('document.deleted', 'document', id, actor, role, {
      filename: deleted.original_name,
    });
    res.json({ deleted: true, id });
  } catch (err) {
    handleError(res, err);
  }
});

// Manual Correction Endpoint (records full field-level audit history + enforces approval lock)
const CorrectionBodySchema = z.object({
  invoice_number: z.string().nullable().optional(),
  po_number: z.string().nullable().optional(),
  invoice_date: z.string().nullable().optional(),
  due_date: z.string().nullable().optional(),
  supplier_name: z.string().nullable().optional(),
  customer_name: z.string().nullable().optional(),
  subtotal: z.number().nullable().optional(),
  tax: z.number().nullable().optional(),
  total: z.number().nullable().optional(),
  currency: z.string().nullable().optional(),
  line_items: z.array(LineItemSchema).optional(),
  reason: z.string().max(400).optional(),
  reopen_approved: z.boolean().optional(),
});

apiRouter.patch('/documents/:id/extraction', requireRole('admin', 'analyst'), async (req, res) => {
  try {
    const id = String(req.params.id);
    const doc = getDocumentById(id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const patch = CorrectionBodySchema.parse(req.body);
    const { actor, role } = getActor(req);

    const wasApproved = doc.approval_status === 'approved';
    if (wasApproved && (!patch.reopen_approved || (patch.reason?.trim().length ?? 0) < 3)) {
      res.status(409).json({
        error:
          'This document is Approved and locked against silent edits. Enable "Reopen approved document" and provide an audit reason (min 3 chars) to save changes.',
        code: 'APPROVAL_LOCKED',
      });
      return;
    }

    const current = getExtractionByDocumentId(id) ?? {
      id: '',
      document_id: id,
      invoice_number: null,
      po_number: null,
      invoice_date: null,
      due_date: null,
      supplier_name: null,
      customer_name: null,
      subtotal: null,
      tax: null,
      total: null,
      currency: null,
      overall_confidence: null,
      field_evidence: [],
      line_items: [],
      spreadsheet_records: [],
      model_used: 'manual',
      raw_response_json: null,
      chunks_processed: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const scalarFields = [
      'invoice_number',
      'po_number',
      'invoice_date',
      'due_date',
      'supplier_name',
      'customer_name',
      'subtotal',
      'tax',
      'total',
      'currency',
    ] as const;

    const changedFields: string[] = [];
    for (const f of scalarFields) {
      if (patch[f] === undefined) continue;
      const oldVal = current[f];
      const newVal = patch[f] === '' ? null : patch[f];
      if (String(oldVal ?? '') !== String(newVal ?? '')) {
        changedFields.push(f);
        addCorrectionHistory({
          document_id: id,
          field_name: f,
          old_value: oldVal === null || oldVal === undefined ? null : String(oldVal),
          new_value: newVal === null || newVal === undefined ? null : String(newVal),
          reason: patch.reason?.trim() || 'Manual verification edit',
          corrected_by: actor,
          role,
        });
      }
    }

    if (patch.line_items !== undefined) {
      const oldJson = JSON.stringify(current.line_items);
      const newJson = JSON.stringify(patch.line_items);
      if (oldJson !== newJson) {
        changedFields.push('line_items');
        addCorrectionHistory({
          document_id: id,
          field_name: 'line_items',
          old_value: `${current.line_items.length} line item(s)`,
          new_value: `${patch.line_items.length} line item(s)`,
          reason: patch.reason?.trim() || 'Manual line item adjustment',
          corrected_by: actor,
          role,
        });
      }
    }

    const updated = upsertExtractionResult({
      document_id: id,
      invoice_number:
        patch.invoice_number !== undefined ? (patch.invoice_number === '' ? null : patch.invoice_number) : current.invoice_number,
      po_number:
        patch.po_number !== undefined ? (patch.po_number === '' ? null : patch.po_number) : current.po_number,
      invoice_date:
        patch.invoice_date !== undefined ? (patch.invoice_date === '' ? null : patch.invoice_date) : current.invoice_date,
      due_date:
        patch.due_date !== undefined ? (patch.due_date === '' ? null : patch.due_date) : current.due_date,
      supplier_name:
        patch.supplier_name !== undefined ? (patch.supplier_name === '' ? null : patch.supplier_name) : current.supplier_name,
      customer_name:
        patch.customer_name !== undefined ? (patch.customer_name === '' ? null : patch.customer_name) : current.customer_name,
      subtotal: patch.subtotal !== undefined ? patch.subtotal : current.subtotal,
      tax: patch.tax !== undefined ? patch.tax : current.tax,
      total: patch.total !== undefined ? patch.total : current.total,
      currency:
        patch.currency !== undefined
          ? patch.currency === ''
            ? null
            : patch.currency?.toUpperCase() ?? null
          : current.currency,
      overall_confidence: current.overall_confidence,
      field_evidence: current.field_evidence,
      line_items: patch.line_items !== undefined ? patch.line_items : current.line_items,
      spreadsheet_records: current.spreadsheet_records,
      model_used: current.model_used,
      raw_response_json: current.raw_response_json,
      chunks_processed: current.chunks_processed,
    });

    await revalidateDocumentById(id);

    if (wasApproved && changedFields.length > 0) {
      updateDocument(id, {
        approval_status: 'changes_requested',
        approval_updated_by: actor,
        approval_updated_at: new Date().toISOString(),
      });
      addApprovalHistory({
        document_id: id,
        from_status: 'approved',
        to_status: 'changes_requested',
        action: 'reopened_by_edit',
        actor,
        role,
        comment: patch.reason?.trim() || 'Reopened by manual edit',
      });
    }

    addAuditLog('extraction.corrected', 'document', id, actor, role, {
      filename: doc.original_name,
      changed_fields: changedFields,
      reopened_from_approved: wasApproved,
      reason: patch.reason ?? null,
    });

    res.json({
      document: getDocumentById(id),
      extraction: updated,
      validation_issues: listValidationIssues({ documentId: id, resolved: 'all' }),
      corrections: listCorrectionHistory(id, 50),
      approval_history: listApprovalHistory(id, 50),
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Failed Job Reprocessing / Manual Re-run
apiRouter.post('/documents/:id/reprocess', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const id = String(req.params.id);
    const doc = getDocumentById(id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (doc.error_code && NON_RETRYABLE_ERROR_CODES.has(doc.error_code)) {
      res.status(422).json({
        error:
          doc.error_message ||
          `Cannot reprocess file due to non-retryable error (${doc.error_code}). Please upload a valid, unlocked file.`,
        error_code: doc.error_code,
      });
      return;
    }
    const { actor, role } = getActor(req);
    const job = enqueueDocumentJob(id, actor, role);
    addAuditLog('document.reprocessed', 'document', id, actor, role, {
      filename: doc.original_name,
      job_id: job.id,
    });
    res.status(202).json({ job, document: getDocumentById(id) });
  } catch (err) {
    handleError(res, err);
  }
});

// Explicit Single-Document Embedding
apiRouter.post('/documents/:id/embed', requireRole('admin', 'analyst'), async (req, res) => {
  try {
    const id = String(req.params.id);
    const doc = getDocumentById(id);
    const ext = getExtractionByDocumentId(id);
    if (!doc || !ext) {
      res.status(404).json({ error: 'Document or extraction not found.' });
      return;
    }
    const pages = getDocumentPages(id, 5, 0).items;
    const ok = await generateAndStoreDocumentEmbedding(
      id,
      doc.original_name,
      {
        invoice_number: ext.invoice_number,
        invoice_date: ext.invoice_date,
        supplier_name: ext.supplier_name,
        customer_name: ext.customer_name,
        subtotal: ext.subtotal,
        tax: ext.tax,
        total: ext.total,
        currency: ext.currency,
        line_items: ext.line_items,
        field_evidence: ext.field_evidence,
        overall_confidence: ext.overall_confidence,
      },
      pages.map((p) => p.raw_text).join('\n\n')
    );
    res.json({ embedded: ok, model: GEMINI_EMBEDDING_MODEL });
  } catch (err) {
    handleError(res, err);
  }
});

// Jobs Queue
apiRouter.get('/jobs', requireRole('admin', 'analyst', 'viewer'), (req, res) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const items = listProcessingJobs(status, 150);
    res.json({ items, queue: getQueueStats() });
  } catch (err) {
    handleError(res, err);
  }
});

// Validation Center
apiRouter.get('/validation/issues', requireRole('admin', 'analyst', 'viewer'), (req, res) => {
  try {
    const severity = typeof req.query.severity === 'string' ? req.query.severity : 'all';
    const category = typeof req.query.category === 'string' ? req.query.category : 'all';
    const approvalStatus =
      typeof req.query.approval_status === 'string' ? req.query.approval_status : 'all';
    const resolvedParam = req.query.resolved;
    const resolved =
      resolvedParam === 'open' || resolvedParam === 'resolved' ? resolvedParam : 'all';
    const items = listValidationIssues({
      severity,
      category,
      approvalStatus,
      resolved,
      limit: 300,
    });
    res.json({ items });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post('/validation/issues/:id/resolve', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const parsed = z.object({ resolved: z.boolean() }).parse(req.body);
    const { actor, role } = getActor(req);
    const updated = resolveValidationIssue(String(req.params.id), actor, parsed.resolved);
    if (!updated) {
      res.status(404).json({ error: 'Validation issue not found.' });
      return;
    }
    addAuditLog('validation.updated', 'validation_issue', updated.id, actor, role, {
      document_id: updated.document_id,
      resolved: parsed.resolved,
      category: updated.category,
    });
    res.json(updated);
  } catch (err) {
    handleError(res, err);
  }
});

// Cross-Document Verification
apiRouter.get('/cross-verify', requireRole('admin', 'analyst', 'viewer'), (_req, res) => {
  try {
    res.json({ items: listCrossVerifications(40) });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post('/cross-verify/pdf-vs-pdf', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const body = z
      .object({
        left_document_id: z.string().min(1),
        right_document_id: z.string().min(1),
      })
      .parse(req.body);

    const leftDoc = getDocumentById(body.left_document_id);
    const rightDoc = getDocumentById(body.right_document_id);
    const leftExt = getExtractionByDocumentId(body.left_document_id);
    const rightExt = getExtractionByDocumentId(body.right_document_id);

    if (!leftDoc || !rightDoc || !leftExt || !rightExt) {
      res.status(404).json({ error: 'Both documents must exist and have extracted records.' });
      return;
    }

    const tolerance = getSettings().numeric_tolerance;
    const result = comparePdfInvoices(
      {
        document_id: leftDoc.id,
        filename: leftDoc.original_name,
        invoice_number: leftExt.invoice_number,
        invoice_date: leftExt.invoice_date,
        supplier_name: leftExt.supplier_name,
        customer_name: leftExt.customer_name,
        subtotal: leftExt.subtotal,
        tax: leftExt.tax,
        total: leftExt.total,
        currency: leftExt.currency,
        field_evidence: leftExt.field_evidence,
      },
      {
        document_id: rightDoc.id,
        filename: rightDoc.original_name,
        invoice_number: rightExt.invoice_number,
        invoice_date: rightExt.invoice_date,
        supplier_name: rightExt.supplier_name,
        customer_name: rightExt.customer_name,
        subtotal: rightExt.subtotal,
        tax: rightExt.tax,
        total: rightExt.total,
        currency: rightExt.currency,
        field_evidence: rightExt.field_evidence,
      },
      tolerance
    );

    const { actor, role } = getActor(req);
    const saved = insertCrossVerification({
      mode: 'pdf_vs_pdf',
      left_document_id: leftDoc.id,
      left_filename: leftDoc.original_name,
      right_document_id: rightDoc.id,
      right_filename: rightDoc.original_name,
      summary_status: result.summary_status,
      match_count: result.match_count,
      mismatch_count: result.mismatch_count,
      missing_count: result.missing_count,
      field_comparisons: result.field_comparisons,
      record_matches: [],
      created_by: actor,
    });

    addAuditLog('cross_verify.pdf_vs_pdf', 'cross_verification', saved.id, actor, role, {
      left: leftDoc.original_name,
      right: rightDoc.original_name,
      mismatches: result.mismatch_count,
    });

    res.status(201).json(saved);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post('/cross-verify/pdf-vs-spreadsheet', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const body = z
      .object({
        spreadsheet_document_id: z.string().min(1),
        pdf_document_ids: z.array(z.string()).optional(),
      })
      .parse(req.body);

    const sheetDoc = getDocumentById(body.spreadsheet_document_id);
    const sheetExt = getExtractionByDocumentId(body.spreadsheet_document_id);
    if (!sheetDoc || !sheetExt) {
      res.status(404).json({ error: 'Spreadsheet document not found.' });
      return;
    }
    if (sheetExt.spreadsheet_records.length === 0) {
      res.status(400).json({ error: 'Selected spreadsheet contains no parsed invoice rows.' });
      return;
    }

    const candidateDocs =
      body.pdf_document_ids && body.pdf_document_ids.length > 0
        ? body.pdf_document_ids.map((id) => getDocumentById(id)).filter((d): d is NonNullable<typeof d> => Boolean(d))
        : listDocuments({ limit: 200 }).items.filter(
            (d) => (d.file_type === 'pdf' || d.file_type === 'jpg' || d.file_type === 'png' || d.file_type === 'tiff') && d.status !== 'failed'
          );

    const pdfInvoices = candidateDocs
      .map((doc) => {
        const ext = getExtractionByDocumentId(doc.id);
        if (!ext || (!ext.invoice_number && ext.total === null)) return null;
        return {
          document_id: doc.id,
          filename: doc.original_name,
          invoice_number: ext.invoice_number,
          invoice_date: ext.invoice_date,
          supplier_name: ext.supplier_name,
          customer_name: ext.customer_name,
          subtotal: ext.subtotal,
          tax: ext.tax,
          total: ext.total,
          currency: ext.currency,
          field_evidence: ext.field_evidence,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const tolerance = getSettings().numeric_tolerance;
    const result = compareInvoicesAgainstSpreadsheet(pdfInvoices, sheetExt.spreadsheet_records, tolerance);

    const { actor, role } = getActor(req);
    const saved = insertCrossVerification({
      mode: 'pdf_vs_spreadsheet',
      left_document_id: body.pdf_document_ids?.length ? body.pdf_document_ids.join(',') : 'all-pdfs',
      left_filename: `${pdfInvoices.length} Extracted Document${pdfInvoices.length === 1 ? '' : 's'}`,
      right_document_id: sheetDoc.id,
      right_filename: sheetDoc.original_name,
      summary_status: result.summary_status,
      match_count: result.match_count,
      mismatch_count: result.mismatch_count,
      missing_count: result.missing_count,
      field_comparisons: [],
      record_matches: result.record_matches,
      created_by: actor,
    });

    addAuditLog('cross_verify.pdf_vs_spreadsheet', 'cross_verification', saved.id, actor, role, {
      spreadsheet: sheetDoc.original_name,
      pdfs_compared: pdfInvoices.length,
      mismatches: result.mismatch_count,
      missing: result.missing_count,
    });

    res.status(201).json(saved);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post('/cross-verify/three-way', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const body = z
      .object({
        po_document_id: z.string().min(1),
        delivery_note_document_id: z.string().min(1),
        invoice_document_id: z.string().min(1),
      })
      .parse(req.body);

    const poDoc = getDocumentById(body.po_document_id);
    const grnDoc = getDocumentById(body.delivery_note_document_id);
    const invDoc = getDocumentById(body.invoice_document_id);
    const poExt = getExtractionByDocumentId(body.po_document_id);
    const grnExt = getExtractionByDocumentId(body.delivery_note_document_id);
    const invExt = getExtractionByDocumentId(body.invoice_document_id);

    if (!poDoc || !grnDoc || !invDoc || !poExt || !grnExt || !invExt) {
      res.status(404).json({ error: 'All three documents (PO, Delivery Note, and Invoice) must exist and have extracted records.' });
      return;
    }

    const tolerance = getSettings().numeric_tolerance;
    const result = compareThreeWayDocuments(
      {
        document_id: poDoc.id,
        filename: poDoc.original_name,
        invoice_number: poExt.invoice_number,
        po_number: poExt.po_number,
        invoice_date: poExt.invoice_date,
        supplier_name: poExt.supplier_name,
        customer_name: poExt.customer_name,
        subtotal: poExt.subtotal,
        tax: poExt.tax,
        total: poExt.total,
        currency: poExt.currency,
        line_items: poExt.line_items,
      },
      {
        document_id: grnDoc.id,
        filename: grnDoc.original_name,
        invoice_number: grnExt.invoice_number,
        po_number: grnExt.po_number,
        invoice_date: grnExt.invoice_date,
        supplier_name: grnExt.supplier_name,
        customer_name: grnExt.customer_name,
        subtotal: grnExt.subtotal,
        tax: grnExt.tax,
        total: grnExt.total,
        currency: grnExt.currency,
        line_items: grnExt.line_items,
      },
      {
        document_id: invDoc.id,
        filename: invDoc.original_name,
        invoice_number: invExt.invoice_number,
        po_number: invExt.po_number,
        invoice_date: invExt.invoice_date,
        supplier_name: invExt.supplier_name,
        customer_name: invExt.customer_name,
        subtotal: invExt.subtotal,
        tax: invExt.tax,
        total: invExt.total,
        currency: invExt.currency,
        line_items: invExt.line_items,
      },
      tolerance
    );

    const { actor, role } = getActor(req);
    const saved = insertCrossVerification({
      mode: 'three_way_match',
      left_document_id: poDoc.id,
      left_filename: poDoc.original_name,
      right_document_id: grnDoc.id,
      right_filename: grnDoc.original_name,
      third_document_id: invDoc.id,
      third_filename: invDoc.original_name,
      summary_status: result.summary_status,
      match_count: result.match_count,
      mismatch_count: result.mismatch_count,
      missing_count: result.missing_count,
      field_comparisons: [],
      record_matches: [],
      three_way_summary: result.three_way_summary,
      created_by: actor,
    });

    addAuditLog('cross_verify.three_way_match', 'cross_verification', saved.id, actor, role, {
      po: poDoc.original_name,
      grn: grnDoc.original_name,
      invoice: invDoc.original_name,
      mismatches: result.mismatch_count,
      missing: result.missing_count,
    });

    res.status(201).json(saved);
  } catch (err) {
    handleError(res, err);
  }
});

// Accounting Exports & Export History
function hydrateAccountingDocs(documentIds: string[]): AccountingExportDoc[] {
  const out: AccountingExportDoc[] = [];
  for (const id of documentIds) {
    const doc = getDocumentById(id);
    const ext = getExtractionByDocumentId(id);
    if (!doc || !ext) continue;
    out.push({
      document_id: doc.id,
      filename: doc.original_name,
      doc_category: doc.doc_category,
      invoice_number: ext.invoice_number,
      po_number: ext.po_number,
      invoice_date: ext.invoice_date,
      due_date: ext.due_date,
      supplier_name: ext.supplier_name,
      customer_name: ext.customer_name,
      currency: ext.currency,
      subtotal: ext.subtotal,
      tax: ext.tax,
      total: ext.total,
      line_items: ext.line_items,
    });
  }
  return out;
}

apiRouter.post('/exports/accounting', requireRole('admin', 'analyst'), (req, res) => {
  try {
    const body = z
      .object({
        format: z.enum(['tally_xml', 'quickbooks_csv', 'journal_csv', 'journal_xlsx']),
        document_ids: z.array(z.string().min(1)).min(1).max(100),
      })
      .parse(req.body);

    const docs = hydrateAccountingDocs(body.document_ids);
    if (docs.length === 0) {
      res.status(404).json({ error: 'None of the requested documents contain extracted accounting data.' });
      return;
    }

    const payload = buildAccountingExportPayload(body.format, docs);
    const { actor, role } = getActor(req);
    const log = insertExportLog({
      format: body.format,
      filename: payload.filename,
      document_ids: docs.map((d) => d.document_id),
      exported_by: actor,
      role,
    });

    addAuditLog('export.accounting', 'export_log', log.id, actor, role, {
      format: body.format,
      filename: payload.filename,
      document_count: docs.length,
    });

    res.setHeader('Content-Type', payload.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${payload.filename}"`);
    res.setHeader('X-Export-Log-Id', log.id);
    res.send(payload.data);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get('/exports/history', requireRole('admin', 'analyst', 'viewer'), (_req, res) => {
  try {
    res.json({ items: listExportLogs(80) });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get('/exports/history/:id/download', requireRole('admin', 'analyst', 'viewer'), (req, res) => {
  try {
    const log = getExportLogById(String(req.params.id));
    if (!log) {
      res.status(404).json({ error: 'Export log entry not found.' });
      return;
    }
    const docs = hydrateAccountingDocs(log.document_ids);
    if (docs.length === 0) {
      res.status(404).json({ error: 'Source documents for this export are no longer available.' });
      return;
    }
    const payload = buildAccountingExportPayload(log.format, docs);
    res.setHeader('Content-Type', payload.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${log.filename}"`);
    res.send(payload.data);
  } catch (err) {
    handleError(res, err);
  }
});

// Email Ingestion: IMAP Config + Real TCP/TLS Test + Poll + Webhook
apiRouter.get('/email/imap', requireRole('admin', 'analyst', 'viewer'), (_req, res) => {
  try {
    res.json({ config: toPublicImapConfig(getImapConfigRaw()) });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.put('/email/imap', requireRole('admin'), (req, res) => {
  try {
    const schema = z.object({
      enabled: z.boolean().optional(),
      host: z.string().max(255).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      tls: z.boolean().optional(),
      username: z.string().max(255).optional(),
      password: z.string().max(500).optional(),
      clear_password: z.boolean().optional(),
      folder: z.string().max(120).optional(),
      webhook_secret: z.string().max(255).optional(),
      clear_webhook_secret: z.boolean().optional(),
    });
    const body = schema.parse(req.body);
    const updated = saveImapConfig(body);
    const { actor, role } = getActor(req);
    addAuditLog('email.imap_updated', 'settings', 'imap_settings', actor, role, {
      host: updated.host,
      port: updated.port,
      tls: updated.tls,
      enabled: updated.enabled,
      password_updated: Boolean(body.password || body.clear_password),
    });
    res.json({ config: updated });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post('/email/imap/test', requireRole('admin'), async (req, res) => {
  try {
    const raw = getImapConfigRaw();
    const override = z
      .object({
        host: z.string().max(255).optional(),
        port: z.number().int().min(1).max(65535).optional(),
        tls: z.boolean().optional(),
        username: z.string().max(255).optional(),
        password: z.string().max(500).optional(),
      })
      .partial()
      .parse(req.body ?? {});

    const effective = {
      ...raw,
      host: override.host !== undefined ? override.host.trim() : raw.host,
      port: override.port ?? raw.port,
      tls: override.tls ?? raw.tls,
      username: override.username !== undefined ? override.username.trim() : raw.username,
      password: override.password !== undefined && override.password !== '' ? override.password : raw.password,
    };

    const result = await testImapConnection(effective);
    const updated = updateImapTestResult(result.status, result.message, result.tested_at);
    const { actor, role } = getActor(req);
    addAuditLog('email.imap_tested', 'settings', 'imap_settings', actor, role, {
      host: effective.host,
      port: effective.port,
      status: result.status,
    });

    res.json({ result, config: updated });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post('/email/imap/sync', requireRole('admin', 'analyst'), async (req, res) => {
  try {
    const cfg = getImapConfigRaw();
    const { actor, role } = getActor(req);
    const settings = getSettings();
    const maxBytes = settings.max_file_size_mb * 1024 * 1024;

    const rawMessages = await fetchUnseenImapMessages(cfg, 10);
    const importedEntries: UploadResultEntry[] = [];
    for (let i = 0; i < rawMessages.length; i++) {
      const imported = importRawEmailBuffer({
        emlBuffer: rawMessages[i],
        storedFilenameForError: generateStoredFilename(`imap-msg-${i + 1}.eml`),
        displayName: `imap-message-${i + 1}.eml`,
        sourceType: 'imap',
        actor,
        role,
        maxBytes,
      });
      importedEntries.push(...imported.results);
    }

    res.json({
      messages_fetched: rawMessages.length,
      accepted_count: importedEntries.filter((e) => e.accepted).length,
      rejected_count: importedEntries.filter((e) => !e.accepted).length,
      results: importedEntries,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to sync IMAP inbox.',
    });
  }
});

apiRouter.post('/email/inbound', (req, res) => {
  try {
    const cfg = getImapConfigRaw();
    if (cfg.webhook_secret) {
      const headerSecret = req.header('x-webhook-secret') ?? '';
      const authHeader = req.header('authorization') ?? '';
      const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      if (headerSecret !== cfg.webhook_secret && bearer !== cfg.webhook_secret) {
        res.status(401).json({ error: 'Invalid or missing webhook secret.' });
        return;
      }
    }

    const { actor, role } = getActor(req);
    const settings = getSettings();
    const maxBytes = settings.max_file_size_mb * 1024 * 1024;

    // 1. Raw RFC-822 text body
    if (typeof req.body === 'string' && req.body.trim().length > 0) {
      const imported = importRawEmailBuffer({
        emlBuffer: Buffer.from(req.body, 'utf8'),
        storedFilenameForError: generateStoredFilename('webhook-inbound.eml'),
        displayName: 'webhook-inbound.eml',
        sourceType: 'webhook',
        actor,
        role,
        maxBytes,
      });
      res.status(201).json({
        accepted_count: imported.results.filter((r) => r.accepted).length,
        rejected_count: imported.results.filter((r) => !r.accepted).length,
        results: imported.results,
      });
      return;
    }

    // 2. JSON payload with raw_eml / raw_eml_base64 or attachments array
    const body = z
      .object({
        from: z.string().optional(),
        subject: z.string().optional(),
        date: z.string().optional(),
        message_id: z.string().optional(),
        raw_eml: z.string().optional(),
        raw_eml_base64: z.string().optional(),
        attachments: z
          .array(
            z.object({
              filename: z.string().min(1),
              content_base64: z.string().min(1),
            })
          )
          .optional(),
      })
      .parse(req.body);

    if (body.raw_eml || body.raw_eml_base64) {
      const buf = body.raw_eml_base64
        ? Buffer.from(body.raw_eml_base64, 'base64')
        : Buffer.from(body.raw_eml ?? '', 'utf8');
      const imported = importRawEmailBuffer({
        emlBuffer: buf,
        storedFilenameForError: generateStoredFilename('webhook-email.eml'),
        displayName: body.subject ? `${sanitizeDisplayFilename(body.subject)}.eml` : 'webhook-email.eml',
        sourceType: 'webhook',
        actor,
        role,
        maxBytes,
      });
      res.status(201).json({
        accepted_count: imported.results.filter((r) => r.accepted).length,
        rejected_count: imported.results.filter((r) => !r.accepted).length,
        results: imported.results,
      });
      return;
    }

    if (!body.attachments || body.attachments.length === 0) {
      res.status(400).json({ error: 'Provide raw_eml, raw_eml_base64, or a non-empty attachments array.' });
      return;
    }

    const emailMeta = {
      from: body.from ?? null,
      subject: body.subject ?? null,
      date: body.date ?? null,
      message_id: body.message_id ?? null,
      source_type: 'webhook' as const,
    };

    const results: UploadResultEntry[] = [];
    for (const att of body.attachments.slice(0, MAX_UPLOAD_FILES_PER_BATCH)) {
      const content = Buffer.from(att.content_base64, 'base64');
      const displayName = sanitizeDisplayFilename(att.filename);
      const storedName = generateStoredFilename(displayName);
      const safePath = resolveSafeUploadPath(storedName);
      fs.writeFileSync(safePath, content);
      const insp = inspectUploadedFile(safePath, displayName, maxBytes);

      const doc = insertDocument({
        filename: storedName,
        original_name: displayName,
        file_type: insp.fileType,
        mime_type: insp.mimeType,
        file_size: content.length,
        sha256: insp.sha256,
        status: insp.valid ? 'uploaded' : 'failed',
        error_code: insp.errorCode,
        error_message: insp.errorMessage,
        uploaded_by: actor,
        source_email_metadata: emailMeta,
      });

      if (!insp.valid) {
        results.push({ document: doc, job_id: null, accepted: false });
        continue;
      }
      const job = enqueueDocumentJob(doc.id, actor, role);
      addAuditLog('email.webhook_imported', 'document', doc.id, actor, role, {
        filename: displayName,
        from: body.from ?? null,
        subject: body.subject ?? null,
        job_id: job.id,
      });
      results.push({ document: getDocumentById(doc.id), job_id: job.id, accepted: true });
    }

    res.status(201).json({
      accepted_count: results.filter((r) => r.accepted).length,
      rejected_count: results.filter((r) => !r.accepted).length,
      results,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Keyword, Semantic (Gemini Embeddings), & Hybrid Search
apiRouter.get('/search', requireRole('admin', 'analyst', 'viewer'), async (req, res) => {
  try {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const modeRaw = typeof req.query.mode === 'string' ? req.query.mode : 'hybrid';
    const mode: 'keyword' | 'semantic' | 'hybrid' =
      modeRaw === 'keyword' || modeRaw === 'semantic' ? modeRaw : 'hybrid';
    const fileType = typeof req.query.file_type === 'string' ? req.query.file_type : 'all';

    if (!query) {
      res.json({ query: '', mode, items: [], semantic_available: isGeminiConfigured(), semantic_error: null });
      return;
    }

    const db = getDb();
    const tokens = query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .slice(0, 8);

    // 1. Keyword search across metadata, extraction fields, and raw page text
    const likePattern = `%${query}%`;
    const kwRows = db
      .prepare(
        `SELECT d.id, d.original_name, d.file_type, d.status,
                e.invoice_number, e.supplier_name, e.customer_name, e.total, e.currency, e.invoice_date,
                p.page_number, p.raw_text
         FROM documents d
         LEFT JOIN extraction_results e ON e.document_id = d.id
         LEFT JOIN document_pages p ON p.document_id = d.id AND p.raw_text LIKE ?
         WHERE (? = 'all' OR d.file_type = ?)
           AND (
             d.original_name LIKE ?
             OR COALESCE(e.invoice_number, '') LIKE ?
             OR COALESCE(e.supplier_name, '') LIKE ?
             OR COALESCE(e.customer_name, '') LIKE ?
             OR COALESCE(e.currency, '') LIKE ?
             OR p.raw_text IS NOT NULL
           )
         LIMIT 120`
      )
      .all(likePattern, fileType, fileType, likePattern, likePattern, likePattern, likePattern, likePattern) as Array<
      Record<string, unknown>
    >;

    const keywordMap = new Map<
      string,
      { doc: Record<string, unknown>; score: number; matchedPage: number | null; snippet: string }
    >();

    for (const r of kwRows) {
      const id = String(r.id);
      const qLower = query.toLowerCase();
      let score = 0;
      const fields = [
        { v: String(r.original_name ?? ''), w: 3.0 },
        { v: String(r.invoice_number ?? ''), w: 4.5 },
        { v: String(r.supplier_name ?? ''), w: 3.5 },
        { v: String(r.customer_name ?? ''), w: 2.5 },
        { v: String(r.raw_text ?? ''), w: 1.5 },
      ];
      for (const f of fields) {
        const lower = f.v.toLowerCase();
        if (lower.includes(qLower)) score += f.w;
        for (const t of tokens) {
          if (lower.includes(t)) score += f.w * 0.25;
        }
      }
      const raw = String(r.raw_text ?? '');
      let snippet = '';
      if (raw) {
        const idx = raw.toLowerCase().indexOf(qLower);
        const start = idx >= 0 ? Math.max(0, idx - 55) : 0;
        snippet = raw.slice(start, start + 180).replace(/\s+/g, ' ').trim();
      } else {
        snippet = [r.invoice_number, r.supplier_name, r.customer_name].filter(Boolean).join(' · ');
      }

      const prev = keywordMap.get(id);
      if (!prev || score > prev.score) {
        keywordMap.set(id, {
          doc: r,
          score,
          matchedPage: r.page_number !== null && r.page_number !== undefined ? Number(r.page_number) : null,
          snippet,
        });
      }
    }

    // 2. Semantic vector search via Gemini embeddings (when requested & configured)
    const semanticMap = new Map<string, { score: number; preview: string }>();
    let semanticError: string | null = null;
    const embeddings = listDocumentEmbeddings();

    if (mode === 'semantic' || mode === 'hybrid') {
      if (!isGeminiConfigured()) {
        semanticError = 'GEMINI_API_KEY is not configured; semantic search unavailable.';
      } else if (embeddings.length === 0) {
        semanticError = 'No documents are indexed with embeddings yet. Click "Index Documents" to generate Gemini embeddings.';
      } else {
        try {
          const { vector: queryVector } = await generateEmbedding(query);
          for (const emb of embeddings) {
            const sim = cosineSimilarity(queryVector, emb.vector);
            if (sim > 0.25) {
              semanticMap.set(emb.document_id, { score: sim, preview: emb.text_preview });
            }
          }
        } catch (err) {
          semanticError = err instanceof Error ? err.message : 'Semantic embedding search failed.';
        }
      }
    }

    // Normalize & combine scores
    const maxKw = Math.max(...Array.from(keywordMap.values()).map((v) => v.score), 1);
    const candidateIds = new Set<string>();
    if (mode === 'keyword' || mode === 'hybrid') {
      for (const id of keywordMap.keys()) candidateIds.add(id);
    }
    if (mode === 'semantic' || mode === 'hybrid') {
      for (const id of semanticMap.keys()) candidateIds.add(id);
    }

    const items: SearchResultItem[] = [];
    for (const id of candidateIds) {
      const kw = keywordMap.get(id);
      const sem = semanticMap.get(id);
      const doc = getDocumentById(id);
      if (!doc) continue;
      if (fileType !== 'all' && doc.file_type !== fileType) continue;

      const kwNorm = kw ? Math.min(1, kw.score / maxKw) : 0;
      const semNorm = sem ? Math.max(0, Math.min(1, sem.score)) : 0;

      const combined =
        mode === 'keyword'
          ? kwNorm
          : mode === 'semantic'
            ? semNorm
            : kwNorm * 0.45 + semNorm * 0.55;

      if (combined <= 0.01) continue;

      items.push({
        document_id: doc.id,
        filename: doc.original_name,
        file_type: doc.file_type,
        status: doc.status,
        invoice_number: doc.invoice_number ?? null,
        supplier_name: doc.supplier_name ?? null,
        total: doc.total ?? null,
        currency: doc.currency ?? null,
        invoice_date: doc.invoice_date ?? null,
        score: Math.round(combined * 1000) / 1000,
        keyword_score: Math.round(kwNorm * 1000) / 1000,
        semantic_score: Math.round(semNorm * 1000) / 1000,
        match_type: kw && sem ? 'hybrid' : sem ? 'semantic' : 'keyword',
        matched_page: kw?.matchedPage ?? null,
        snippet: kw?.snippet || sem?.preview.slice(0, 180) || '',
      });
    }

    items.sort((a, b) => b.score - a.score);
    res.json({
      query,
      mode,
      items: items.slice(0, 50),
      semantic_available: isGeminiConfigured(),
      indexed_count: embeddings.length,
      semantic_error: semanticError,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Batch embed all extracted documents that do not yet have embeddings
apiRouter.post('/search/reindex', requireRole('admin', 'analyst'), async (req, res) => {
  try {
    if (!isGeminiConfigured()) {
      res.status(400).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    const { items } = listDocuments({ limit: 100 });
    let indexed = 0;
    let skipped = 0;
    let errors = 0;
    let lastError: string | null = null;

    for (const doc of items) {
      if (doc.status === 'failed') {
        skipped++;
        continue;
      }
      const ext = getExtractionByDocumentId(doc.id);
      if (!ext) {
        skipped++;
        continue;
      }
      const pages = getDocumentPages(doc.id, 4, 0).items;
      try {
        const ok = await generateAndStoreDocumentEmbedding(
          doc.id,
          doc.original_name,
          {
            invoice_number: ext.invoice_number,
            invoice_date: ext.invoice_date,
            supplier_name: ext.supplier_name,
            customer_name: ext.customer_name,
            subtotal: ext.subtotal,
            tax: ext.tax,
            total: ext.total,
            currency: ext.currency,
            line_items: ext.line_items,
            field_evidence: ext.field_evidence,
            overall_confidence: ext.overall_confidence,
          },
          pages.map((p) => p.raw_text).join('\n\n')
        );
        if (ok) indexed++;
        else skipped++;
      } catch (err) {
        errors++;
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    const { actor, role } = getActor(req);
    addAuditLog('search.reindexed', 'search_index', null, actor, role, {
      indexed,
      skipped,
      errors,
    });

    res.json({ indexed, skipped, errors, last_error: lastError, model: GEMINI_EMBEDDING_MODEL });
  } catch (err) {
    handleError(res, err);
  }
});

// Processing History & Audit Logs
apiRouter.get('/history', requireRole('admin', 'analyst', 'viewer'), (_req, res) => {
  try {
    res.json({
      audit_logs: listAuditLogs(150),
      corrections: listCorrectionHistory(undefined, 100),
      approval_history: listApprovalHistory(undefined, 100),
      export_logs: listExportLogs(80),
      jobs: listProcessingJobs('all', 100),
    });
  } catch (err) {
    handleError(res, err);
  }
});

// System Settings
apiRouter.get('/settings', requireRole('admin', 'analyst', 'viewer'), (_req, res) => {
  try {
    const gsVersion = getGhostscriptVersion();
    res.json({
      settings: getSettings(),
      capabilities: {
        gemini_configured: isGeminiConfigured(),
        extraction_model: GEMINI_EXTRACTION_MODEL,
        embedding_model: GEMINI_EMBEDDING_MODEL,
        database_engine: 'SQLite (node:sqlite WAL mode)',
        auth_enforced: isAuthEnforced(),
        supported_formats: ['PDF', 'JPG', 'PNG', 'TIFF', 'XLSX', 'XLS', 'CSV', 'EML'],
        ocr_renderer: gsVersion ? `Ghostscript ${gsVersion} + Sharp + Gemini Vision` : 'pdf-lib + Gemini Document OCR',
        ocr_page_cap: MAX_SCANNED_OCR_PAGES_PER_JOB,
        ocr_batch_size: SCANNED_OCR_BATCH_SIZE,
        max_upload_files: MAX_UPLOAD_FILES_PER_BATCH,
        hard_max_file_size_mb: HARD_MAX_FILE_SIZE_MB,
        large_pdf_strategy: 'Bounded page-by-page extraction with scanned-page OCR fallback & keyword-filtered LLM chunking',
        queue_recovery: 'SQLite-persisted jobs automatically re-queued on server restart up to max_retries',
      },
    });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.patch('/settings', requireRole('admin'), (req, res) => {
  try {
    const schema = z.object({
      max_file_size_mb: z.number().min(1).max(HARD_MAX_FILE_SIZE_MB).optional(),
      pdf_chunk_pages: z.number().int().min(1).max(20).optional(),
      worker_concurrency: z.number().int().min(1).max(6).optional(),
      max_retries: z.number().int().min(0).max(5).optional(),
      confidence_threshold: z.number().min(0.1).max(0.99).optional(),
      numeric_tolerance: z.number().min(0).max(1).optional(),
      ocr_preprocess_enabled: z.boolean().optional(),
      auto_embed_on_extract: z.boolean().optional(),
    });
    const parsed = schema.parse(req.body);
    const updated = saveSettings(parsed);
    const { actor, role } = getActor(req);
    addAuditLog('settings.updated', 'settings', 'system_settings', actor, role, parsed);
    res.json({ settings: updated });
  } catch (err) {
    handleError(res, err);
  }
});

// Actual Measured Evaluation Report (read from data/evaluation-report.json if present)
apiRouter.get('/evaluation', requireRole('admin', 'analyst', 'viewer'), (_req, res) => {
  try {
    const reportPath = path.resolve(getDataDir(), 'evaluation-report.json');
    if (!fs.existsSync(reportPath)) {
      res.json({ available: false, report: null });
      return;
    }
    const raw = fs.readFileSync(reportPath, 'utf8');
    const report = JSON.parse(raw) as EvaluationReport;
    res.json({ available: true, report });
  } catch (err) {
    handleError(res, err);
  }
});

// Clean JSON error responses for Multer upload limit violations and unexpected API errors
apiRouter.use((err: unknown, _req: Request, res: Response, _next: () => void) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const configuredMb = getSettings().max_file_size_mb;
      res.status(413).json({
        error: `File exceeds the maximum allowed upload size (configured: ${configuredMb} MB, hard ceiling: ${HARD_MAX_FILE_SIZE_MB} MB).`,
        code: 'FILE_TOO_LARGE',
      });
      return;
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      res.status(400).json({
        error: `Too many files uploaded in one batch. Maximum is ${MAX_UPLOAD_FILES_PER_BATCH} files per request.`,
        code: 'TOO_MANY_FILES',
      });
      return;
    }
    res.status(400).json({ error: `Upload error: ${err.message}`, code: err.code });
    return;
  }
  handleError(res, err, 'Unexpected API error.');
});
